import { NextResponse } from "next/server";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import AdmZip from "adm-zip";
import { getCurrentUser, logAudit } from "@/lib/server";
import { can } from "@/lib/permissions";
import { createPreUpgradeSnapshot, TARGET_SCHEMA_VERSION } from "@/lib/upgrade-engine";
import { validateSqliteDatabaseFile } from "@/lib/sqlite-validation";
import {
  buildRestorePendingManifest,
  createRestoreStaging,
  discardRestoreStaging,
  isPathInside,
  PendingRestoreError,
  publishRestorePendingManifest,
  resolveRuntimePaths,
  restoreManifestPath,
  assertNoPendingRestore,
  type RestorePart,
} from "@/lib/runtime-paths";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const PART_IDS = new Set<RestorePart>(["database", "storage", "scripts", "config"]);
const MAX_BACKUP_SIZE = 500 * 1024 * 1024;
const MAX_UNCOMPRESSED_SIZE = 1024 * 1024 * 1024;
const MAX_ENTRY_COUNT = 10_000;
const SQLITE_MAGIC_HEADER = "SQLite format 3\0";

class UserFacingError extends Error {}

interface PartManifestEntry {
  id: string;
  name: string;
  size: number;
  count: number;
}

type ZipEntry = ReturnType<InstanceType<typeof AdmZip>["getEntries"]>[number];

function normalizedEntryName(entry: ZipEntry): string {
  return entry.entryName.replace(/\\/g, "/");
}

function assertSafeEntryName(name: string): void {
  if (
    !name ||
    name.startsWith("/") ||
    /^[a-zA-Z]:/.test(name) ||
    name.includes("\0") ||
    name.split("/").some((segment) => segment === "..")
  ) {
    throw new UserFacingError("أرشيف النسخة الاحتياطية يحتوي على مسار غير آمن");
  }
}

function assertNotSymlinkEntry(entry: ZipEntry): void {
  const candidate = entry as unknown as { attr?: number; header?: { attr?: number } };
  const attributes = candidate.attr ?? candidate.header?.attr ?? 0;
  const unixMode = (attributes >>> 16) & 0xffff;
  if ((unixMode & 0o170000) === 0o120000) {
    throw new UserFacingError("أرشيف النسخة الاحتياطية يحتوي على رابط رمزي غير مسموح");
  }
}

function validateEntries(entries: ZipEntry[]): void {
  if (entries.length > MAX_ENTRY_COUNT) {
    throw new UserFacingError(`عدد الملفات في الأرشيف يتجاوز الحد الآمن (${MAX_ENTRY_COUNT} ملف)`);
  }
  let declaredTotal = 0;
  const names = new Set<string>();
  for (const entry of entries) {
    const name = normalizedEntryName(entry);
    assertSafeEntryName(name);
    assertNotSymlinkEntry(entry);
    if (names.has(name)) throw new UserFacingError("الأرشيف يحتوي على مسارات ملفات مكررة");
    names.add(name);
    const size = Number(entry.header?.size ?? 0);
    if (!Number.isSafeInteger(size) || size < 0) {
      throw new UserFacingError("حجم غير صالح داخل ملف الأرشيف");
    }
    declaredTotal += size;
    if (declaredTotal > MAX_UNCOMPRESSED_SIZE) {
      throw new UserFacingError("الحجم الإجمالي بعد فك الضغط يتجاوز الحد الآمن المسموح به");
    }
  }
}

function restartInstructions(): string {
  return "تم تجهيز الاستعادة فقط ولم تُعدّل قاعدة البيانات أو ملفات التخزين الحية. أوقف خادم EDMS ثم أعد تشغيل التطبيق ليتولى Electron تطبيق العملية من مجلد التجهيز؛ لا تحذف ملف restore-pending.json قبل اكتمال إعادة التشغيل.";
}

/**
 * POST /api/restore — validate and stage a restore, never apply it online.
 *
 * Phase 1 (ZIP only) returns the selectable manifest. Phase 2 additionally
 * requires selectedParts and confirmRestart=true. Every selected part is staged
 * under dataDir/restore-staging/<operationId>; storage/scripts/config are not
 * merged into live locations. The response therefore says restartRequired and
 * never reports the restore as applied.
 */
export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user || !can(user, "settings.manage")) {
    return NextResponse.json({ ok: false, error: "غير مصرح" }, { status: 403 });
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json(
      { ok: false, error: "طلب غير صالح — يلزم إرسال بيانات متعددة الأجزاء" },
      { status: 400 },
    );
  }

  const file = form.get("file");
  const selectedValues = form
    .getAll("selectedParts")
    .map((value) => String(value).trim())
    .filter(Boolean);

  let zip: InstanceType<typeof AdmZip>;
  let manifest: { app: string; parts?: PartManifestEntry[] };
  try {
    if (
      !file ||
      typeof file !== "object" ||
      !("arrayBuffer" in file) ||
      typeof (file as File).arrayBuffer !== "function"
    ) {
      throw new UserFacingError("لم يتم إرفاق ملف ZIP");
    }
    if ("size" in file && typeof (file as { size?: unknown }).size === "number") {
      if ((file as { size: number }).size > MAX_BACKUP_SIZE) {
        throw new UserFacingError("حجم ملف النسخة الاحتياطية يتجاوز الحد المسموح (500 ميجابايت)");
      }
    }
    const buffer = Buffer.from(await file.arrayBuffer());
    if (buffer.length > MAX_BACKUP_SIZE) {
      throw new UserFacingError("حجم ملف النسخة الاحتياطية يتجاوز الحد المسموح (500 ميجابايت)");
    }
    zip = new AdmZip(buffer);
    validateEntries(zip.getEntries());
    const manifestEntry = zip.getEntry("manifest.json");
    if (!manifestEntry) throw new UserFacingError("الملف لا يحتوي على manifest.json");
    manifest = JSON.parse(manifestEntry.getData().toString("utf8")) as typeof manifest;
    if (manifest.app !== "edms-archive") {
      throw new UserFacingError("هذا ليس ملف نسخة احتياطية صالح لهذا التطبيق");
    }
  } catch (error) {
    return NextResponse.json(
      {
        ok: false,
        error: error instanceof Error ? error.message : "ملف ZIP غير صالح",
      },
      { status: 400 },
    );
  }

  if (selectedValues.length === 0) {
    const parts = (Array.isArray(manifest.parts) ? manifest.parts : []).map((part) => ({
      id: part.id,
      name: part.name,
      size: part.size ?? 0,
      count: part.count ?? 0,
    }));
    return NextResponse.json({ ok: true, needSelection: true, manifest: { parts } });
  }

  if (selectedValues.some((id) => !PART_IDS.has(id as RestorePart))) {
    return NextResponse.json({ ok: false, error: "تم اختيار جزء غير مدعوم" }, { status: 400 });
  }
  if (form.get("confirmRestart") !== "true") {
    return NextResponse.json(
      { ok: false, error: "يلزم تأكيد إعادة التشغيل قبل تجهيز الاستعادة", restartRequired: true },
      { status: 400 },
    );
  }
  const selectedParts = (["database", "storage", "scripts", "config"] as RestorePart[])
    .filter((id) => selectedValues.includes(id));
  const dirs = resolveRuntimePaths();

  try {
    assertNoPendingRestore(dirs.dataDir);
  } catch (error) {
    if (error instanceof PendingRestoreError) {
      return NextResponse.json(
        { ok: false, error: "توجد عملية استعادة مجدولة بالفعل؛ راجعها قبل بدء عملية أخرى" },
        { status: 409 },
      );
    }
    throw error;
  }

  // Mandatory, verified safety snapshot. A null/failed snapshot is a hard stop,
  // before any staging directory or live restore-related mutation is made.
  try {
    const safetySnapshot = await createPreUpgradeSnapshot("pre-restore");
    if (!safetySnapshot) throw new Error("No live database was available for a safety snapshot");
  } catch (error) {
    console.error("[restore] safety snapshot failed", error);
    return NextResponse.json(
      { ok: false, error: "فشل إنشاء لقطة الأمان الموثقة؛ لم تبدأ الاستعادة" },
      { status: 500 },
    );
  }

  let stagingDir: string | null = null;
  let manifestPublished = false;
  try {
    const operation = createRestoreStaging(dirs.dataDir);
    stagingDir = operation.stagingDir;
    let extractedBytesTotal = 0;
    const trackBytes = (length: number) => {
      extractedBytesTotal += length;
      if (extractedBytesTotal > MAX_UNCOMPRESSED_SIZE) {
        throw new UserFacingError("الحجم الفعلي بعد فك الضغط يتجاوز الحد الآمن المسموح به");
      }
    };

    for (const id of selectedParts) {
      if (id === "database") {
        const staged = await stageDatabasePending(zip, stagingDir, trackBytes);
        if (!staged) throw new UserFacingError("الملف لا يحتوي على قاعدة بيانات (database/edms.db)");
      } else if (id === "storage" || id === "scripts") {
        const count = extractPartToStaging(zip, `${id}/`, path.join(stagingDir, id), trackBytes);
        if (count === 0) throw new UserFacingError(`الأرشيف لا يحتوي على الجزء المحدد (${id})`);
      } else if (id === "config") {
        const entry = zip.getEntry("config/env");
        if (!entry) throw new UserFacingError("الملف لا يحتوي على إعدادات النظام (config/env)");
        const data = entry.getData();
        trackBytes(data.length);
        const configDir = path.join(stagingDir, "config");
        mkdirSync(configDir, { recursive: true });
        writeFileSync(path.join(configDir, "env"), data, { flag: "wx" });
      }
    }

    const pending = buildRestorePendingManifest({
      dataDir: dirs.dataDir,
      operationId: operation.operationId,
      stagingDir,
      parts: selectedParts,
      pendingDb: selectedParts.includes("database"),
      config: selectedParts.includes("config"),
    });
    publishRestorePendingManifest(dirs.dataDir, pending);
    manifestPublished = true;

    await logAudit({
      userId: user.id,
      userName: user.name,
      action: "system.restore",
      entityType: "system",
      details: `تجهيز استعادة تتطلب إعادة تشغيل (${selectedParts.join(", ")})`,
    });

    return NextResponse.json({
      ok: true,
      applied: [],
      pendingRestart: selectedParts,
      restartRequired: true,
      restartInstructions: restartInstructions(),
      operationId: operation.operationId,
    });
  } catch (error) {
    if (manifestPublished) rmSync(restoreManifestPath(dirs.dataDir), { force: true });
    if (stagingDir) discardRestoreStaging(dirs.dataDir, stagingDir);
    console.error("[restore] staging failed", error);
    if (error instanceof PendingRestoreError) {
      return NextResponse.json(
        { ok: false, error: "توجد عملية استعادة مجدولة بالفعل؛ لم يتم استبدالها" },
        { status: 409 },
      );
    }
    const message = error instanceof UserFacingError
      ? error.message
      : "فشل تجهيز الاستعادة — لم تُعدّل الملفات الحية";
    return NextResponse.json(
      { ok: false, error: message, applied: [], restartRequired: false },
      { status: error instanceof UserFacingError ? 400 : 500 },
    );
  }
}

function assertNoSymlinkChain(realTarget: string, targetDir: string, destination: string): void {
  const rel = path.relative(targetDir, destination);
  const segments = rel.split(/[\\/]/).filter(Boolean);
  let current = targetDir;
  for (const segment of segments) {
    current = path.join(current, segment);
    if (!existsSync(current)) continue;
    const stat = lstatSync(current);
    if (stat.isSymbolicLink()) throw new UserFacingError("مسار التجهيز يحتوي على رابط رمزي");
    if (stat.isDirectory()) {
      const real = realpathSync(current);
      if (!isPathInside(realTarget, real)) throw new UserFacingError("مسار التجهيز يخرج عن مجلد العملية");
    }
  }
}

/** Extract into a new operation directory with traversal and symlink guards. */
function extractPartToStaging(
  zip: InstanceType<typeof AdmZip>,
  prefix: string,
  targetDir: string,
  trackBytes: (length: number) => void,
): number {
  mkdirSync(targetDir, { recursive: true });
  if (lstatSync(targetDir).isSymbolicLink()) throw new UserFacingError("مسار التجهيز رابط رمزي");
  const realTarget = realpathSync(targetDir);
  let count = 0;

  for (const entry of zip.getEntries()) {
    if (entry.isDirectory) continue;
    const name = normalizedEntryName(entry);
    if (!name.startsWith(prefix)) continue;
    const rel = name.slice(prefix.length).replace(/^\/+/, "");
    if (!rel) continue;
    assertSafeEntryName(rel);
    assertNotSymlinkEntry(entry);
    const destination = path.resolve(targetDir, rel);
    if (!isPathInside(targetDir, destination)) throw new UserFacingError("مسار ملف داخل الأرشيف غير آمن");
    assertNoSymlinkChain(realTarget, targetDir, destination);
    mkdirSync(path.dirname(destination), { recursive: true });
    if (!isPathInside(realTarget, realpathSync(path.dirname(destination)))) {
      throw new UserFacingError("مسار التجهيز يخرج عن مجلد العملية");
    }
    if (existsSync(destination) && lstatSync(destination).isSymbolicLink()) {
      throw new UserFacingError("ملف التجهيز رابط رمزي");
    }
    const data = entry.getData();
    trackBytes(data.length);
    writeFileSync(destination, data, { flag: "wx" });
    count += 1;
  }
  return count;
}

/** Quick prefilter only; route acceptance always requires isolated SQLite validation. */
export function isValidSqliteFormat(buffer: Buffer): boolean {
  return buffer.length >= 512 && buffer.subarray(0, 16).toString("latin1") === SQLITE_MAGIC_HEADER;
}

/** Stage a DB and its optional legacy WAL as one generation, then validate both. */
async function stageDatabasePending(
  zip: InstanceType<typeof AdmZip>,
  stagingDir: string,
  trackBytes: (length: number) => void,
): Promise<boolean> {
  const main = zip.getEntry("database/edms.db");
  if (!main) return false;
  const databaseDir = path.join(stagingDir, "database");
  mkdirSync(databaseDir, { recursive: true });
  const mainBytes = main.getData();
  trackBytes(mainBytes.length);
  if (!isValidSqliteFormat(mainBytes)) {
    throw new UserFacingError("ملف قاعدة البيانات مبتور أو ليس بصيغة SQLite 3 صالحة");
  }
  const pendingDb = path.join(databaseDir, "edms.db");
  writeFileSync(pendingDb, mainBytes, { flag: "wx" });

  const wal = zip.getEntry("database/edms.db-wal");
  if (wal) {
    assertNotSymlinkEntry(wal);
    const bytes = wal.getData();
    trackBytes(bytes.length);
    writeFileSync(`${pendingDb}-wal`, bytes, { flag: "wx" });
  }

  try {
    await validateSqliteDatabaseFile(pendingDb, TARGET_SCHEMA_VERSION);
  } catch (error) {
    throw new UserFacingError(
      `قاعدة البيانات المجهزة لم تجتز فحوص السلامة والمخطط: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return true;
}
