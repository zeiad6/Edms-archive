import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import { db, client, dbReady } from "@/db";
import { APP_VERSION } from "@/lib/version";
import { resolveRuntimePaths } from "@/lib/runtime-paths";
import { validateSqliteDatabaseFile } from "@/lib/sqlite-validation";

/**
 * Target SQLite `PRAGMA user_version` schema level.
 *
 * Version history:
 *   0 — Legacy unversioned schema (v1.0.0 – v1.0.7)
 *   1 — Base tables + indexes + users auth columns (username, password_hash, must_change_password)
 *   2 — Document soft-delete (deleted_at, deleted_by_id) & metadata columns (keywords, source, notes, doc_type, doc_type_id)
 *   3 — Additive documents.ocr_text column + repair literal 'CURRENT_TIMESTAMP' strings + doc_type_id backfill
 *   4 — Revocable server-side sessions with effective user, real actor and expiry
 *   5 — Durable OCR jobs and persistent transactionally maintained FTS5
 */
export const TARGET_SCHEMA_VERSION = 5;
export const MAX_PRE_UPGRADE_SNAPSHOTS = 5;

export interface AppVersionRecord {
  version: string;
  schemaVersion: number;
  updatedAt: string;
  lastSnapshot?: string | null;
}

export interface SnapshotInfo {
  name: string;
  path: string;
  size: number;
  createdAt: string;
  version: string;
}

/**
 * Resolve the active database file path and data directory from `DATABASE_URL`
 * or `EDMS_DATA_DIR`.
 */
export function resolveDataPaths(): { dataDir: string; dbFile: string; backupsDir: string; versionFile: string } {
  const { dataDir, dbFile } = resolveRuntimePaths();
  return {
    dataDir,
    dbFile,
    backupsDir: path.join(dataDir, "backups", "pre-upgrade"),
    versionFile: path.join(dataDir, "app-version.json"),
  };
}

/**
 * Compare two semver-like strings (`1.0.7` vs `1.0.0`).
 * Returns >0 if a > b, <0 if a < b, 0 if equal.
 */
export function compareSemver(a: string, b: string): number {
  const pa = a.replace(/^v/i, "").split(/[.-]/).map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.replace(/^v/i, "").split(/[.-]/).map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

export async function readRecordedAppVersion(): Promise<AppVersionRecord | null> {
  const { versionFile } = resolveDataPaths();
  try {
    const raw = await fs.readFile(versionFile, "utf8");
    const parsed = JSON.parse(raw) as Partial<AppVersionRecord>;
    if (typeof parsed.version === "string") {
      return {
        version: parsed.version,
        schemaVersion: typeof parsed.schemaVersion === "number" ? parsed.schemaVersion : 0,
        updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date().toISOString(),
        lastSnapshot: parsed.lastSnapshot ?? null,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export async function writeRecordedAppVersion(record: AppVersionRecord): Promise<void> {
  const { dataDir, versionFile } = resolveDataPaths();
  await fs.mkdir(dataDir, { recursive: true });
  const tmpFile = `${versionFile}.tmp`;
  await fs.writeFile(tmpFile, JSON.stringify(record, null, 2) + "\n", "utf8");
  await fs.rename(tmpFile, versionFile);
}

export async function getSchemaUserVersion(): Promise<number> {
  const rows = (await db.all(sql`PRAGMA user_version`)) as Array<{ user_version?: number }>;
  return Number(rows[0]?.user_version ?? 0);
}

/**
 * Run SQLite integrity_check and foreign_key_check.
 * Throws if the database is corrupted or violates foreign key constraints.
 */
export async function verifyDatabaseIntegrity(opts: { enforceForeignKeys?: boolean } = {}): Promise<{
  integrityOk: boolean;
  foreignKeyViolations: number;
}> {
  const integrityRows = (await db.all(sql`PRAGMA integrity_check`)) as Array<Record<string, unknown>>;
  const firstVal = integrityRows[0] ? String(Object.values(integrityRows[0])[0] ?? "") : "";
  const integrityOk = integrityRows.length === 1 && firstVal.toLowerCase() === "ok";
  if (!integrityOk) {
    throw new Error(`فشل فحص سلامة قاعدة البيانات (PRAGMA integrity_check): ${ JSON.stringify(integrityRows) }`);
  }

  const fkRows = (await db.all(sql`PRAGMA foreign_key_check`)) as Array<Record<string, unknown>>;
  if (opts.enforceForeignKeys && fkRows.length > 0) {
    throw new Error(`فشل فحص المفاتيح الأجنبية (PRAGMA foreign_key_check): ${fkRows.length} مخالفة`);
  }

  return {
    integrityOk: true,
    foreignKeyViolations: fkRows.length,
  };
}

/**
 * Keep only the newest `maxKeep` snapshot `.db` files in `backupsDir`.
 */
export async function prunePreUpgradeSnapshots(
  backupsDir: string,
  maxKeep: number = MAX_PRE_UPGRADE_SNAPSHOTS,
): Promise<void> {
  try {
    const entries = await fs.readdir(backupsDir, { withFileTypes: true });
    const dbFiles: Array<{ name: string; fullPath: string; mtimeMs: number }> = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".db")) continue;
      const fullPath = path.join(backupsDir, entry.name);
      const st = await fs.stat(fullPath);
      dbFiles.push({ name: entry.name, fullPath, mtimeMs: st.mtimeMs });
    }
    // Sort newest first (by mtime, then lexicographically by name descending)
    dbFiles.sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name));
    const toDelete = dbFiles.slice(maxKeep);
    for (const old of toDelete) {
      await fs.rm(old.fullPath, { force: true });
      await fs.rm(`${old.fullPath}-wal`, { force: true });
      await fs.rm(`${old.fullPath}-shm`, { force: true });
    }
  } catch (err) {
    console.warn("[upgrade] failed to prune old pre-upgrade snapshots:", err);
  }
}

/**
 * Create and independently validate an atomic online snapshot. VACUUM INTO is
 * mandatory: a raw DB/WAL copy or an unchecked checkpoint can omit committed
 * WAL-resident rows, so every failure aborts the operation.
 */
export async function createPreUpgradeSnapshot(fromVersionLabel?: string): Promise<string | null> {
  await dbReady;
  const { dbFile, backupsDir } = resolveDataPaths();
  let liveStat: import("node:fs").Stats;
  try {
    liveStat = await fs.stat(dbFile);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  if (!liveStat.isFile() || liveStat.size === 0) return null;

  await fs.mkdir(backupsDir, { recursive: true });
  const versionTag = (fromVersionLabel || APP_VERSION).replace(/[^a-zA-Z0-9._-]/g, "_");
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const unique = randomBytes(6).toString("hex");
  const fileName = `edms-pre-v${versionTag}-${stamp}-${unique}.db`;
  const snapshotPath = path.join(backupsDir, fileName);
  const temporaryPath = path.join(backupsDir, `.${fileName}.${unique}.tmp`);
  let published = false;

  try {
    const escapedPath = temporaryPath.replace(/\\/g, "/").replace(/'/g, "''");
    await client.execute(`VACUUM INTO '${escapedPath}'`);
    await validateSqliteDatabaseFile(temporaryPath, TARGET_SCHEMA_VERSION);
    await fs.rename(temporaryPath, snapshotPath);
    published = true;
  } catch (error) {
    throw new Error(
      `Verified VACUUM INTO snapshot failed: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  } finally {
    if (!published) {
      await Promise.all([
        fs.rm(temporaryPath, { force: true }),
        fs.rm(`${temporaryPath}-wal`, { force: true }),
        fs.rm(`${temporaryPath}-shm`, { force: true }),
      ]).catch(() => undefined);
    }
  }

  await prunePreUpgradeSnapshots(backupsDir, MAX_PRE_UPGRADE_SNAPSHOTS);
  return snapshotPath;
}

/**
 * Compatibility stub only. File replacement is exclusively an offline boot
 * operation; copying bytes over the open shared client can destroy live WAL data.
 */
export async function rollbackFromPreUpgradeSnapshot(snapshotPath: string): Promise<void> {
  void snapshotPath;
  throw new Error(
    "Online snapshot rollback is unsafe and disabled; stage the snapshot and apply it while the server is stopped",
  );
}

/**
 * List available pre-upgrade snapshots sorted newest-first.
 */
export async function listPreUpgradeSnapshots(): Promise<SnapshotInfo[]> {
  const { backupsDir } = resolveDataPaths();
  if (!existsSync(backupsDir)) return [];
  try {
    const entries = await fs.readdir(backupsDir, { withFileTypes: true });
    const out: SnapshotInfo[] = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".db")) continue;
      const fullPath = path.join(backupsDir, entry.name);
      const st = await fs.stat(fullPath);
      const m = /^edms-pre-v([^-]+(?:\.[^-]+)*)-(\d{4}-\d{2}-\d{2}T.+)\.db$/.exec(entry.name);
      out.push({
        name: entry.name,
        path: fullPath,
        size: st.size,
        createdAt: st.mtime.toISOString(),
        version: m?.[1] ?? "unknown",
      });
    }
    out.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.name.localeCompare(a.name));
    return out;
  } catch {
    return [];
  }
}

/**
 * @deprecated Raw synchronous DB/WAL copies are not a safe snapshot protocol.
 * Use createPreUpgradeSnapshot while online, or Electron's verified offline
 * checkpoint/copy protocol before any database client has been opened.
 */
export function ensurePreUpgradeBackupSync(dataDir: string, currentVersion: string): string | null {
  void dataDir;
  void currentVersion;
  throw new Error("Raw synchronous pre-upgrade copies are disabled; use a verified snapshot protocol");
}
