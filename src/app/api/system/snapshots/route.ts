import { NextRequest, NextResponse } from "next/server";
import { constants, copyFileSync, createReadStream, existsSync, lstatSync, mkdirSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { getCurrentUser, logAudit } from "@/lib/server";
import { can } from "@/lib/permissions";
import { APP_VERSION } from "@/lib/version";
import {
  TARGET_SCHEMA_VERSION,
  createPreUpgradeSnapshot,
  getSchemaUserVersion,
  listPreUpgradeSnapshots,
  readRecordedAppVersion,
  resolveDataPaths,
  verifyDatabaseIntegrity,
} from "@/lib/upgrade-engine";
import { validateSqliteDatabaseFile } from "@/lib/sqlite-validation";
import {
  assertNoPendingRestore,
  buildRestorePendingManifest,
  createRestoreStaging,
  discardRestoreStaging,
  PendingRestoreError,
  publishRestorePendingManifest,
  restoreManifestPath,
} from "@/lib/runtime-paths";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const SAFE_SNAPSHOT_NAME = /^edms-pre-v[a-zA-Z0-9._-]+\.db$/;
const RESTART_INSTRUCTIONS = "تم تجهيز اللقطة فقط ولم تُعدّل قاعدة البيانات الحية أو ملفات WAL/SHM. أوقف خادم EDMS وأعد تشغيل التطبيق ليطبّق Electron العملية المجهزة.";

export async function GET(request: NextRequest) {
  const user = await getCurrentUser();
  if (!user || !can(user, "settings.manage")) {
    return NextResponse.json({ ok: false, error: "غير مصرح" }, { status: 403 });
  }

  const downloadName = request.nextUrl.searchParams.get("download");
  if (downloadName) {
    if (!SAFE_SNAPSHOT_NAME.test(downloadName)) {
      return NextResponse.json({ ok: false, error: "اسم ملف اللقطة غير صالح" }, { status: 400 });
    }
    const { backupsDir } = resolveDataPaths();
    const targetPath = path.join(backupsDir, downloadName);
    if (!existsSync(targetPath)) {
      return NextResponse.json({ ok: false, error: "اللقطة غير موجودة" }, { status: 404 });
    }
    const size = statSync(targetPath).size;
    const stream = Readable.toWeb(createReadStream(targetPath)) as ReadableStream<Uint8Array>;
    return new NextResponse(stream, {
      status: 200,
      headers: {
        "Content-Type": "application/x-sqlite3",
        "Content-Length": String(size),
        "Content-Disposition": `attachment; filename="${downloadName}"`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  const [schemaVersion, recordedApp, snapshots, integrity] = await Promise.all([
    getSchemaUserVersion(),
    readRecordedAppVersion(),
    listPreUpgradeSnapshots(),
    verifyDatabaseIntegrity({ enforceForeignKeys: false }).catch(() => ({
      integrityOk: false,
      foreignKeyViolations: -1,
    })),
  ]);

  return NextResponse.json({
    ok: true,
    appVersion: APP_VERSION,
    schemaVersion,
    targetSchemaVersion: TARGET_SCHEMA_VERSION,
    integrityOk: integrity.integrityOk,
    foreignKeyViolations: integrity.foreignKeyViolations,
    recordedApp,
    snapshots: snapshots.map((snapshot) => ({
      name: snapshot.name,
      size: snapshot.size,
      createdAt: snapshot.createdAt,
      version: snapshot.version,
    })),
  });
}

export async function POST(request: NextRequest) {
  const user = await getCurrentUser();
  if (!user || !can(user, "settings.manage")) {
    return NextResponse.json({ ok: false, error: "غير مصرح" }, { status: 403 });
  }

  let body: { action?: string; name?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: "طلب غير صالح" }, { status: 400 });
  }

  if (body.action === "create") {
    try {
      const snapshotPath = await createPreUpgradeSnapshot(APP_VERSION);
      if (!snapshotPath) {
        return NextResponse.json({ ok: false, error: "تعذّر إنشاء لقطة احتياطية" }, { status: 500 });
      }
      await logAudit({
        userId: user.id,
        userName: user.name,
        action: "system.snapshot_create",
        entityType: "system",
        details: `إنشاء لقطة ترقية احتياطية: ${path.basename(snapshotPath)}`,
      });
      const snapshots = await listPreUpgradeSnapshots();
      return NextResponse.json({
        ok: true,
        created: path.basename(snapshotPath),
        snapshots: snapshots.map((snapshot) => ({
          name: snapshot.name,
          size: snapshot.size,
          createdAt: snapshot.createdAt,
          version: snapshot.version,
        })),
      });
    } catch (error) {
      console.error("[snapshots] create failed", error);
      return NextResponse.json(
        { ok: false, error: "فشل VACUUM INTO أو التحقق من اللقطة؛ لم يتم استخدام نسخة خام" },
        { status: 500 },
      );
    }
  }

  if (body.action === "restore") {
    const name = String(body.name || "").trim();
    if (!SAFE_SNAPSHOT_NAME.test(name)) {
      return NextResponse.json({ ok: false, error: "اسم اللقطة غير صالح" }, { status: 400 });
    }
    const { dataDir, backupsDir } = resolveDataPaths();
    const targetPath = path.join(backupsDir, name);
    if (!existsSync(targetPath) || !lstatSync(targetPath).isFile() || lstatSync(targetPath).isSymbolicLink()) {
      return NextResponse.json({ ok: false, error: "ملف اللقطة غير موجود أو غير آمن" }, { status: 404 });
    }

    try {
      assertNoPendingRestore(dataDir);
    } catch (error) {
      if (error instanceof PendingRestoreError) {
        return NextResponse.json(
          { ok: false, error: "توجد عملية استعادة مجدولة بالفعل؛ لم يتم استبدالها" },
          { status: 409 },
        );
      }
      throw error;
    }

    try {
      const safetySnapshot = await createPreUpgradeSnapshot("before-snapshot-restore");
      if (!safetySnapshot) throw new Error("No live database was available for a safety snapshot");
    } catch (error) {
      console.error("[snapshots] safety snapshot failed", error);
      return NextResponse.json(
        { ok: false, error: "فشل إنشاء لقطة الأمان الموثقة؛ لم تبدأ الاستعادة" },
        { status: 500 },
      );
    }

    let stagingDir: string | null = null;
    let manifestPublished = false;
    try {
      const operation = createRestoreStaging(dataDir);
      stagingDir = operation.stagingDir;
      const databaseDir = path.join(stagingDir, "database");
      mkdirSync(databaseDir, { recursive: true });
      const pendingDb = path.join(databaseDir, "edms.db");
      copyFileSync(targetPath, pendingDb, constants.COPYFILE_EXCL);
      const legacyWal = `${targetPath}-wal`;
      if (existsSync(legacyWal)) {
        if (!lstatSync(legacyWal).isFile() || lstatSync(legacyWal).isSymbolicLink()) {
          throw new Error("Snapshot WAL is not a regular file");
        }
        copyFileSync(legacyWal, `${pendingDb}-wal`, constants.COPYFILE_EXCL);
      }
      // SHM is transient and is intentionally never copied. SQLite rebuilds it
      // while validating the staged main+WAL generation.
      await validateSqliteDatabaseFile(pendingDb, TARGET_SCHEMA_VERSION);

      const pending = buildRestorePendingManifest({
        dataDir,
        operationId: operation.operationId,
        stagingDir,
        parts: ["database"],
        pendingDb: true,
      });
      publishRestorePendingManifest(dataDir, pending);
      manifestPublished = true;

      await logAudit({
        userId: user.id,
        userName: user.name,
        action: "system.snapshot_restore",
        entityType: "system",
        details: `تجهيز استعادة لقطة تتطلب إعادة تشغيل: ${name}`,
      });

      return NextResponse.json({
        ok: true,
        applied: [],
        pendingRestart: true,
        restartRequired: true,
        restartInstructions: RESTART_INSTRUCTIONS,
        scheduled: name,
        operationId: operation.operationId,
      });
    } catch (error) {
      if (manifestPublished) rmSync(restoreManifestPath(dataDir), { force: true });
      if (stagingDir) discardRestoreStaging(dataDir, stagingDir);
      console.error("[snapshots] staging failed", error);
      if (error instanceof PendingRestoreError) {
        return NextResponse.json(
          { ok: false, error: "توجد عملية استعادة مجدولة بالفعل؛ لم يتم استبدالها" },
          { status: 409 },
        );
      }
      return NextResponse.json(
        {
          ok: false,
          error: `لم تجتز اللقطة التجهيز أو التحقق: ${error instanceof Error ? error.message : String(error)}`,
          applied: [],
        },
        { status: 400 },
      );
    }
  }

  return NextResponse.json({ ok: false, error: "إجراء غير مدعوم" }, { status: 400 });
}
