import { NextResponse } from "next/server";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { randomBytes } from "node:crypto";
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
const RESTORE_UPLOAD_TTL_MS = 10 * 60 * 1000;
const UPLOAD_TOKEN_PATTERN = /^[a-f0-9]{64}$/;

class UserFacingError extends Error {}

class UploadTokenError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

interface PartManifestEntry {
  id: string;
  name: string;
  size: number;
  count: number;
}

interface ArchiveManifest {
  app: string;
  parts?: PartManifestEntry[];
}

interface ParsedArchive {
  zip: InstanceType<typeof AdmZip>;
  manifest: ArchiveManifest;
  buffer: Buffer;
}

interface RestoreUploadMetadata {
  userId: string;
  expiresAt: number;
}

interface RestoreUploadPaths {
  archivePath: string;
  metadataPath: string;
}

type CurrentAdmin = NonNullable<Awaited<ReturnType<typeof getCurrentUser>>>;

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

function parseArchive(buffer: Buffer): ParsedArchive {
  if (buffer.length > MAX_BACKUP_SIZE) {
    throw new UserFacingError("حجم ملف النسخة الاحتياطية يتجاوز الحد المسموح (500 ميجابايت)");
  }
  const zip = new AdmZip(buffer);
  validateEntries(zip.getEntries());
  const manifestEntry = zip.getEntry("manifest.json");
  if (!manifestEntry) throw new UserFacingError("الملف لا يحتوي على manifest.json");
  const manifest = JSON.parse(manifestEntry.getData().toString("utf8")) as ArchiveManifest;
  if (manifest.app !== "edms-archive") {
    throw new UserFacingError("هذا ليس ملف نسخة احتياطية صالح لهذا التطبيق");
  }
  return { zip, manifest, buffer };
}

async function readUploadedArchive(file: FormDataEntryValue | null): Promise<ParsedArchive> {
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
  return parseArchive(Buffer.from(await file.arrayBuffer()));
}

function invalidUploadToken(status = 410): UploadTokenError {
  return new UploadTokenError("رمز رفع الاستعادة غير صالح أو منتهي الصلاحية؛ اختر الملف مجدداً", status);
}

function ensureRestoreUploadDir(dataDir: string): string {
  const uploadDir = path.resolve(dataDir, "restore-uploads");
  if (!isPathInside(path.resolve(dataDir), uploadDir) || uploadDir === path.resolve(dataDir)) {
    throw new Error("Restore upload directory escapes the data directory");
  }
  mkdirSync(uploadDir, { recursive: true, mode: 0o700 });
  const stat = lstatSync(uploadDir);
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new Error("Restore upload directory is unsafe");
  }
  chmodSync(uploadDir, 0o700);
  if (!isPathInside(realpathSync(dataDir), realpathSync(uploadDir))) {
    throw new Error("Restore upload directory resolves outside the data directory");
  }
  return uploadDir;
}

function restoreUploadPaths(uploadDir: string, token: string): RestoreUploadPaths {
  if (!UPLOAD_TOKEN_PATTERN.test(token)) throw invalidUploadToken(400);
  const archivePath = path.resolve(uploadDir, `${token}.zip`);
  const metadataPath = path.resolve(uploadDir, `${token}.json`);
  if (
    path.dirname(archivePath) !== path.resolve(uploadDir) ||
    path.dirname(metadataPath) !== path.resolve(uploadDir) ||
    !isPathInside(uploadDir, archivePath) ||
    !isPathInside(uploadDir, metadataPath)
  ) {
    throw invalidUploadToken(400);
  }
  return { archivePath, metadataPath };
}

function discardRestoreUpload(paths: RestoreUploadPaths): void {
  // Remove metadata first so a crashed cleanup cannot leave a usable token.
  for (const filePath of [paths.metadataPath, paths.archivePath]) {
    try {
      rmSync(filePath, { force: true });
    } catch {
      // A later request's stale cleanup retries orphaned upload artifacts.
    }
  }
}

function readUploadMetadata(metadataPath: string): RestoreUploadMetadata | null {
  try {
    const stat = lstatSync(metadataPath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4096) return null;
    const value = JSON.parse(readFileSync(metadataPath, "utf8")) as Partial<RestoreUploadMetadata>;
    if (
      !value ||
      typeof value.userId !== "string" ||
      typeof value.expiresAt !== "number" ||
      !Number.isSafeInteger(value.expiresAt) ||
      value.expiresAt < 0
    ) {
      return null;
    }
    return { userId: value.userId, expiresAt: value.expiresAt };
  } catch {
    return null;
  }
}

function cleanupStaleRestoreUploads(uploadDir: string): void {
  const now = Date.now();
  let entries: string[];
  try {
    entries = readdirSync(uploadDir);
  } catch {
    return;
  }

  const tokens = new Set<string>();
  for (const entry of entries) {
    const match = /^([a-f0-9]{64})\.(?:zip|json)$/.exec(entry);
    if (match) tokens.add(match[1]);
  }

  for (const token of tokens) {
    const paths = restoreUploadPaths(uploadDir, token);
    try {
      const metadataStat = lstatSync(paths.metadataPath);
      const metadata = readUploadMetadata(paths.metadataPath);
      if (metadata?.expiresAt !== undefined && metadata.expiresAt <= now) {
        discardRestoreUpload(paths);
        continue;
      }
      if (!metadata && now - metadataStat.mtimeMs >= RESTORE_UPLOAD_TTL_MS) {
        discardRestoreUpload(paths);
        continue;
      }
      if (!existsSync(paths.archivePath) && now - metadataStat.mtimeMs >= RESTORE_UPLOAD_TTL_MS) {
        discardRestoreUpload(paths);
      }
    } catch {
      // Missing metadata leaves an orphaned ZIP. Clean it only after a full TTL,
      // so a concurrent phase-1 write is never mistaken for a stale upload.
      try {
        const archiveStat = lstatSync(paths.archivePath);
        if (now - archiveStat.mtimeMs >= RESTORE_UPLOAD_TTL_MS) discardRestoreUpload(paths);
      } catch {
        // Both halves may already have been consumed by another request.
      }
    }
  }
}

function saveRestoreUpload(dataDir: string, userId: number, buffer: Buffer): {
  token: string;
  expiresAt: number;
} {
  const uploadDir = ensureRestoreUploadDir(dataDir);
  cleanupStaleRestoreUploads(uploadDir);
  const expiresAt = Date.now() + RESTORE_UPLOAD_TTL_MS;

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const token = randomBytes(32).toString("hex");
    const paths = restoreUploadPaths(uploadDir, token);
    try {
      writeFileSync(paths.archivePath, buffer, { flag: "wx", mode: 0o600 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw error;
    }

    try {
      const metadata: RestoreUploadMetadata = { userId: String(userId), expiresAt };
      writeFileSync(paths.metadataPath, JSON.stringify(metadata), {
        encoding: "utf8",
        flag: "wx",
        mode: 0o600,
      });
      return { token, expiresAt };
    } catch (error) {
      rmSync(paths.archivePath, { force: true });
      if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw error;
    }
  }
  throw new Error("Could not allocate a unique restore upload token");
}

function claimRestoreUpload(dataDir: string, token: string, userId: number): RestoreUploadPaths {
  if (!UPLOAD_TOKEN_PATTERN.test(token)) throw invalidUploadToken(400);
  const uploadDir = ensureRestoreUploadDir(dataDir);
  cleanupStaleRestoreUploads(uploadDir);
  const paths = restoreUploadPaths(uploadDir, token);

  let metadata: RestoreUploadMetadata | null;
  try {
    const archiveStat = lstatSync(paths.archivePath);
    if (!archiveStat.isFile() || archiveStat.isSymbolicLink()) throw new Error("Unsafe upload");
    metadata = readUploadMetadata(paths.metadataPath);
    if (!metadata) throw new Error("Invalid upload metadata");
  } catch {
    // A concurrent winner may already have unlinked the metadata. Leave its
    // ZIP alone; stale cleanup removes genuinely orphaned artifacts later.
    throw invalidUploadToken();
  }

  if (metadata.expiresAt <= Date.now()) {
    discardRestoreUpload(paths);
    throw invalidUploadToken();
  }
  if (metadata.userId !== String(userId)) {
    throw new UploadTokenError("رمز رفع الاستعادة مرتبط بمسؤول آخر", 403);
  }

  try {
    // unlink is deliberately not forced: if two requests race, only one can
    // claim the metadata and therefore only one can consume the upload.
    unlinkSync(paths.metadataPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw invalidUploadToken();
    throw error;
  }
  return paths;
}

function restartInstructions(): string {
  return "تم تجهيز الاستعادة فقط ولم تُعدّل قاعدة البيانات أو ملفات التخزين الحية. أوقف خادم EDMS ثم أعد تشغيل التطبيق ليتولى Electron تطبيق العملية من مجلد التجهيز؛ لا تحذف ملف restore-pending.json قبل اكتمال إعادة التشغيل.";
}

/**
 * POST /api/restore — validate and stage a restore, never apply it online.
 *
 * Phase 1 (ZIP only) validates and stores a short-lived, owner-bound upload,
 * then returns its selectable manifest and an opaque uploadToken. Phase 2 uses
 * that single-use token, selectedParts and confirmRestart=true; it reloads and
 * revalidates the ZIP and consumes the token on every outcome after ownership
 * is verified. The legacy direct ZIP phase 2 remains accepted for API clients.
 * Every selected part is staged under dataDir/restore-staging/<operationId>;
 * storage/scripts/config are never merged into live locations.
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
  const rawToken = form.get("uploadToken");
  if (rawToken !== null && typeof rawToken !== "string") {
    return NextResponse.json({ ok: false, error: "رمز رفع الاستعادة غير صالح" }, { status: 400 });
  }
  const uploadToken = typeof rawToken === "string" ? rawToken.trim() : "";
  if ((rawToken !== null && !uploadToken) || (uploadToken && file !== null)) {
    return NextResponse.json(
      { ok: false, error: "أرسل رمز الرفع فقط في مرحلة تجهيز الاستعادة" },
      { status: 400 },
    );
  }
  const selectedValues = form
    .getAll("selectedParts")
    .map((value) => String(value).trim())
    .filter(Boolean);

  if (!uploadToken) {
    return handleRestoreForm({ user, file, selectedValues, form, archivePath: null });
  }

  let claimed: RestoreUploadPaths;
  try {
    claimed = claimRestoreUpload(resolveRuntimePaths().dataDir, uploadToken, user.id);
  } catch (error) {
    if (error instanceof UploadTokenError) {
      return NextResponse.json({ ok: false, error: error.message }, { status: error.status });
    }
    console.error("[restore] upload token claim failed", error);
    return NextResponse.json(
      { ok: false, error: "تعذّر قراءة ملف الرفع المؤقت؛ اختر الملف مجدداً" },
      { status: 500 },
    );
  }

  try {
    return await handleRestoreForm({ user, file: null, selectedValues, form, archivePath: claimed.archivePath });
  } finally {
    // A valid owner claim is single-use whether validation, snapshot creation,
    // confirmation, staging, publication or auditing succeeds or fails.
    discardRestoreUpload(claimed);
  }
}

async function handleRestoreForm(input: {
  user: CurrentAdmin;
  file: FormDataEntryValue | null;
  selectedValues: string[];
  form: FormData;
  archivePath: string | null;
}): Promise<Response> {
  const { user, file, selectedValues, form, archivePath } = input;
  let parsed: ParsedArchive;
  try {
    if (archivePath) {
      const stat = lstatSync(archivePath);
      if (!stat.isFile() || stat.isSymbolicLink()) {
        throw new UserFacingError("ملف الرفع المؤقت غير صالح؛ اختر الملف مجدداً");
      }
      if (stat.size > MAX_BACKUP_SIZE) {
        throw new UserFacingError("حجم ملف النسخة الاحتياطية يتجاوز الحد المسموح (500 ميجابايت)");
      }
      parsed = parseArchive(readFileSync(archivePath));
    } else {
      parsed = await readUploadedArchive(file);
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
  const { zip, manifest } = parsed;

  if (selectedValues.length === 0) {
    if (archivePath) {
      return NextResponse.json({ ok: false, error: "لم يتم اختيار أي جزء للاستعادة" }, { status: 400 });
    }
    const parts = (Array.isArray(manifest.parts) ? manifest.parts : []).map((part) => ({
      id: part.id,
      name: part.name,
      size: part.size ?? 0,
      count: part.count ?? 0,
    }));
    try {
      const upload = saveRestoreUpload(resolveRuntimePaths().dataDir, user.id, parsed.buffer);
      return NextResponse.json(
        {
          ok: true,
          needSelection: true,
          manifest: { parts },
          uploadToken: upload.token,
          uploadExpiresAt: new Date(upload.expiresAt).toISOString(),
        },
        { headers: { "Cache-Control": "no-store" } },
      );
    } catch (error) {
      console.error("[restore] temporary upload failed", error);
      return NextResponse.json(
        { ok: false, error: "فشل حفظ ملف الرفع المؤقت؛ لم تبدأ الاستعادة" },
        { status: 500 },
      );
    }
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
