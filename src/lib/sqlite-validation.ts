import { createClient } from "@libsql/client";
import { existsSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** Tables present in both the oldest supported EDMS schema and the current one. */
export const CORE_SQLITE_TABLES = ["users", "documents", "document_versions"] as const;

export interface SqliteValidationResult {
  integrityOk: true;
  foreignKeyViolations: 0;
  schemaVersion: number;
}

function localFileUrl(dbPath: string): string {
  return pathToFileURL(dbPath).href;
}

function firstValue(row: unknown): unknown {
  if (!row || typeof row !== "object") return undefined;
  return Object.values(row)[0];
}

function walChecksum(
  bytes: Buffer,
  littleEndian: boolean,
  state: { first: number; second: number },
): void {
  if (bytes.length % 8 !== 0) throw new Error("WAL checksum input is not 8-byte aligned");
  for (let offset = 0; offset < bytes.length; offset += 8) {
    const first = littleEndian ? bytes.readUInt32LE(offset) : bytes.readUInt32BE(offset);
    const second = littleEndian ? bytes.readUInt32LE(offset + 4) : bytes.readUInt32BE(offset + 4);
    state.first = (state.first + first + state.second) >>> 0;
    state.second = (state.second + second + state.first) >>> 0;
  }
}

/** Reject malformed/stale WAL bytes instead of letting SQLite silently ignore them. */
function validateWalGeneration(dbPath: string): void {
  const walPath = `${dbPath}-wal`;
  if (!existsSync(walPath)) return;
  const wal = readFileSync(walPath);
  if (wal.length === 0) return;
  const main = readFileSync(dbPath);
  if (main.length < 100 || main.subarray(0, 16).toString("latin1") !== "SQLite format 3\0") {
    throw new Error("The database header is truncated or invalid");
  }
  const encodedPageSize = main.readUInt16BE(16);
  const mainPageSize = encodedPageSize === 1 ? 65536 : encodedPageSize;
  if (wal.length < 32) throw new Error("The WAL header is truncated");
  const magic = wal.readUInt32BE(0);
  if (magic !== 0x377f0682 && magic !== 0x377f0683) {
    throw new Error("The WAL magic header is invalid");
  }
  if (wal.readUInt32BE(4) !== 3007000) throw new Error("The WAL format version is unsupported");
  const walPageSize = wal.readUInt32BE(8);
  if (walPageSize !== mainPageSize || walPageSize < 512 || walPageSize > 65536) {
    throw new Error("The WAL page size does not match the staged database");
  }
  const frameSize = 24 + walPageSize;
  if ((wal.length - 32) % frameSize !== 0) {
    throw new Error("The WAL contains a truncated frame");
  }

  const littleEndian = magic === 0x377f0682;
  const checksum = { first: 0, second: 0 };
  walChecksum(wal.subarray(0, 24), littleEndian, checksum);
  if (wal.readUInt32BE(24) !== checksum.first || wal.readUInt32BE(28) !== checksum.second) {
    throw new Error("The WAL header checksum is invalid");
  }
  const saltFirst = wal.readUInt32BE(16);
  const saltSecond = wal.readUInt32BE(20);
  let committedFrames = 0;
  for (let offset = 32; offset < wal.length; offset += frameSize) {
    if (wal.readUInt32BE(offset) === 0) throw new Error("The WAL contains an invalid page number");
    if (wal.readUInt32BE(offset + 8) !== saltFirst || wal.readUInt32BE(offset + 12) !== saltSecond) {
      throw new Error("The WAL frame salts do not match its header");
    }
    walChecksum(wal.subarray(offset, offset + 8), littleEndian, checksum);
    walChecksum(wal.subarray(offset + 24, offset + frameSize), littleEndian, checksum);
    if (wal.readUInt32BE(offset + 16) !== checksum.first || wal.readUInt32BE(offset + 20) !== checksum.second) {
      throw new Error("The WAL frame checksum is invalid");
    }
    if (wal.readUInt32BE(offset + 4) !== 0) committedFrames += 1;
  }
  if (committedFrames === 0) throw new Error("The non-empty WAL contains no committed transaction");
}

/**
 * Validate one staged database generation through a connection that is not the
 * application's shared client. SQLite itself resolves a sibling -wal file, so
 * legacy DB+WAL generations are checked with their committed frames applied.
 * No schema migration, checkpoint, VACUUM, or write is performed here.
 */
export async function validateSqliteDatabaseFile(
  dbPath: string,
  maxSchemaVersion: number,
): Promise<SqliteValidationResult> {
  validateWalGeneration(dbPath);
  const isolated = createClient({ url: localFileUrl(dbPath) });
  try {
    await isolated.execute("PRAGMA busy_timeout = 5000");
    await isolated.execute("PRAGMA foreign_keys = ON");
    await isolated.execute("PRAGMA query_only = ON");

    const integrity = await isolated.execute("PRAGMA integrity_check");
    const integrityText = String(firstValue(integrity.rows[0]) ?? "").toLowerCase();
    if (integrity.rows.length !== 1 || integrityText !== "ok") {
      const detail = integrity.rows.map((row) => String(firstValue(row) ?? "")).join("; ");
      throw new Error(`SQLite integrity_check failed${detail ? `: ${detail}` : ""}`);
    }

    const foreignKeys = await isolated.execute("PRAGMA foreign_key_check");
    if (foreignKeys.rows.length !== 0) {
      throw new Error(`SQLite foreign_key_check reported ${foreignKeys.rows.length} violation(s)`);
    }

    const schemaRows = await isolated.execute(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('users', 'documents', 'document_versions')`,
    );
    const tables = new Set(schemaRows.rows.map((row) => String((row as { name?: unknown }).name ?? "")));
    const missing = CORE_SQLITE_TABLES.filter((name) => !tables.has(name));
    if (missing.length > 0) {
      throw new Error(`SQLite backup is missing core table(s): ${missing.join(", ")}`);
    }

    const versionResult = await isolated.execute("PRAGMA user_version");
    const schemaVersion = Number(firstValue(versionResult.rows[0]) ?? 0);
    if (!Number.isSafeInteger(schemaVersion) || schemaVersion < 0) {
      throw new Error("SQLite user_version is invalid");
    }
    if (schemaVersion > maxSchemaVersion) {
      throw new Error(
        `SQLite schema version ${schemaVersion} is newer than supported version ${maxSchemaVersion}`,
      );
    }

    return { integrityOk: true, foreignKeyViolations: 0, schemaVersion };
  } catch (error) {
    throw new Error(
      `Staged SQLite validation failed: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  } finally {
    isolated.close();
  }
}

/** Read all file references from the same verified snapshot used in a backup. */
export async function readSnapshotStorageKeys(snapshotPath: string): Promise<string[]> {
  const isolated = createClient({ url: localFileUrl(snapshotPath) });
  try {
    await isolated.execute("PRAGMA query_only = ON");
    const result = await isolated.execute(`
      SELECT storage_key AS key FROM documents WHERE storage_key IS NOT NULL
      UNION
      SELECT storage_key AS key FROM document_versions WHERE storage_key IS NOT NULL
      UNION
      SELECT thumb_key AS key FROM documents WHERE thumb_key IS NOT NULL
    `);
    return Array.from(
      new Set(
        result.rows
          .map((row) => String((row as { key?: unknown }).key ?? "").trim())
          .filter(Boolean),
      ),
    );
  } finally {
    isolated.close();
  }
}
