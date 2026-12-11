import { NextResponse } from "next/server";
import {
  closeSync,
  createReadStream,
  existsSync,
  lstatSync,
  openSync,
  readdirSync,
  realpathSync,
  statSync,
} from "node:fs";
import path from "node:path";
import { PassThrough, Readable } from "node:stream";
import { ZipArchive } from "archiver";
import { getCurrentUser, logAudit } from "@/lib/server";
import { can } from "@/lib/permissions";
import { APP_VERSION } from "@/lib/version";
import { createPreUpgradeSnapshot } from "@/lib/upgrade-engine";
import { isPathInside, resolveRuntimePaths } from "@/lib/runtime-paths";
import { readSnapshotStorageKeys } from "@/lib/sqlite-validation";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_BACKUP_SIZE = 500 * 1024 * 1024;
const MAX_UNCOMPRESSED_SIZE = 1024 * 1024 * 1024;
const MAX_ENTRY_COUNT = 10_000;

interface ArchiveFile {
  source: string;
  name: string;
  size: number;
}

interface PartDef {
  id: string;
  name: string;
  dir: string | null;
  file: string | null;
}

function configFileSource(): string | null {
  const resourcesPath = (process as { resourcesPath?: string }).resourcesPath;
  if (typeof resourcesPath === "string") {
    const candidate = path.join(resourcesPath, "env");
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function walk(dir: string, output: string[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(fullPath, output);
    else if (entry.isFile()) output.push(fullPath);
    // Symlinks and special files are never followed into an archive.
  }
}

function archiveFile(source: string, name: string): ArchiveFile {
  // Fail during preparation, not after a successful-looking ZIP has started.
  const fd = openSync(source, "r");
  closeSync(fd);
  const stat = statSync(source);
  if (!stat.isFile()) throw new Error(`Backup source is not a regular file: ${name}`);
  return { source, name, size: stat.size };
}

// Every path check uses the configured storage root rather than the server's
// module-level default root.
async function verifyStorageReferences(snapshotPath: string, storageDir: string): Promise<void> {
  const keys = await readSnapshotStorageKeys(snapshotPath);
  if (keys.length === 0) return;
  const realStorage = realpathSync(storageDir);
  for (const key of keys) {
    const absolute = path.resolve(storageDir, key);
    if (!isPathInside(storageDir, absolute)) {
      throw new Error("Database storage reference escapes EDMS_STORAGE_DIR");
    }
    const stat = lstatSync(absolute);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new Error(`Database storage reference is missing or unsafe: ${key}`);
    }
    const realFile = realpathSync(absolute);
    if (!isPathInside(realStorage, realFile)) {
      throw new Error("Database storage reference resolves outside EDMS_STORAGE_DIR");
    }
  }
}

/** Conservative zlib/ZIP bound used to avoid creating archives restore rejects. */
function maximumArchiveSize(files: ArchiveFile[], manifestSize: number): number {
  const bound = (size: number) =>
    size + Math.floor(size / 4096) + Math.floor(size / 16384) + Math.floor(size / 33554432) + 13;
  return files.reduce(
    (total, file) => total + bound(file.size) + 256 + 2 * Buffer.byteLength(file.name),
    bound(manifestSize) + 1024,
  );
}

/**
 * GET /api/backup — stream a ZIP built exclusively from a verified VACUUM INTO
 * snapshot and configured storage/scripts roots. There is no live DB/WAL fallback.
 */
export async function GET() {
  const user = await getCurrentUser();
  if (!user || !can(user, "settings.manage")) {
    return NextResponse.json({ error: "غير مصرح" }, { status: 403 });
  }

  try {
    const dirs = resolveRuntimePaths();
    const snapshotPath = await createPreUpgradeSnapshot(`backup-${APP_VERSION}`);
    if (!snapshotPath) {
      return NextResponse.json(
        { ok: false, error: "تعذّر إنشاء لقطة SQLite موثقة قبل النسخ الاحتياطي" },
        { status: 500 },
      );
    }
    await verifyStorageReferences(snapshotPath, dirs.storageDir);

    const parts: PartDef[] = [
      { id: "database", name: "قاعدة البيانات", dir: null, file: snapshotPath },
      { id: "storage", name: "ملفات التخزين", dir: dirs.storageDir, file: null },
      { id: "scripts", name: "سكربتات النظام", dir: dirs.scriptsDir, file: null },
      { id: "config", name: "إعدادات النظام", dir: null, file: configFileSource() },
    ];
    const manifestParts: Array<{ id: string; name: string; size: number; count: number }> = [];
    const files: ArchiveFile[] = [];

    for (const part of parts) {
      const partFiles: ArchiveFile[] = [];
      if (part.id === "database" && part.file) {
        partFiles.push(archiveFile(part.file, "database/edms.db"));
      } else if (part.dir && existsSync(part.dir)) {
        const sources: string[] = [];
        walk(part.dir, sources);
        for (const source of sources) {
          const rel = path.relative(part.dir, source).split(path.sep).join("/");
          if (path.basename(source) === ".env" || path.basename(source).startsWith(".env.")) continue;
          partFiles.push(archiveFile(source, `${part.id}/${rel}`));
        }
      } else if (part.file && existsSync(part.file)) {
        partFiles.push(archiveFile(part.file, `${part.id}/${path.basename(part.file)}`));
      }

      if (partFiles.length > 0) {
        manifestParts.push({
          id: part.id,
          name: part.name,
          size: partFiles.reduce((sum, file) => sum + file.size, 0),
          count: partFiles.length,
        });
        files.push(...partFiles);
      }
    }

    const totalSize = files.reduce((sum, file) => sum + file.size, 0);
    if (files.length + 1 > MAX_ENTRY_COUNT || totalSize > MAX_UNCOMPRESSED_SIZE) {
      return NextResponse.json(
        { ok: false, error: "محتوى النسخة الاحتياطية يتجاوز حدود الاستعادة الآمنة" },
        { status: 413 },
      );
    }
    const manifest = {
      app: "edms-archive",
      version: APP_VERSION,
      created: new Date().toISOString(),
      parts: manifestParts,
    };
    const manifestJson = JSON.stringify(manifest, null, 2);
    if (maximumArchiveSize(files, Buffer.byteLength(manifestJson)) > MAX_BACKUP_SIZE) {
      return NextResponse.json(
        { ok: false, error: "حجم النسخة الاحتياطية قد يتجاوز حد الاستعادة (500 ميجابايت)" },
        { status: 413 },
      );
    }

    await logAudit({
      userId: user.id,
      userName: user.name,
      action: "system.backup",
      entityType: "system",
      details: "تصدير نسخة احتياطية كاملة للنظام من لقطة موثقة",
    });

    const archive = new ZipArchive({ zlib: { level: 9 } });
    const stream = new PassThrough();
    archive.on("error", (error: Error) => stream.destroy(error));
    stream.on("error", () => archive.abort());
    archive.pipe(stream);

    for (const file of files) {
      const source = createReadStream(file.source);
      // A mid-read source failure is fatal; it is never treated as a skipped file.
      source.on("error", (error) => stream.destroy(error));
      archive.append(source, { name: file.name });
    }
    archive.append(manifestJson, { name: "manifest.json" });
    void Promise.resolve(archive.finalize()).catch((error) => {
      stream.destroy(error instanceof Error ? error : new Error(String(error)));
    });

    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
    const headers = new Headers({
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="edms-backup-${stamp}.zip"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    return new NextResponse(Readable.toWeb(stream) as ReadableStream<Uint8Array>, { headers });
  } catch (error) {
    console.error("[backup] preparation failed", error);
    return NextResponse.json(
      { ok: false, error: "فشل إنشاء نسخة احتياطية موثقة — لم يتم استخدام ملفات قاعدة البيانات الحية" },
      { status: 500 },
    );
  }
}
