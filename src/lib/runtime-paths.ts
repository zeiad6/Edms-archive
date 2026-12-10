import path from "node:path";
import { pathToFileURL } from "node:url";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";

export interface RuntimePaths {
  databaseUrl: string;
  dataDir: string;
  dbFile: string;
  storageDir: string;
  scriptsDir: string;
}

/**
 * Resolve the one database URL used by the application. DATABASE_URL has
 * precedence over EDMS_DATA_DIR, including when it points outside the default
 * data directory.
 */
export function resolveDatabaseUrl(): string {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  if (process.env.EDMS_DATA_DIR) {
    return pathToFileURL(path.resolve(process.env.EDMS_DATA_DIR, "edms.db")).href;
  }
  return "file:./data/edms.db";
}

function decodeFileUrlPath(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new Error("DATABASE_URL contains an invalid percent-encoded file path");
  }
}

/** Resolve a local libsql file URL without silently falling back to data/edms.db. */
export function resolveDatabaseFilePath(databaseUrl: string = resolveDatabaseUrl()): string {
  if (!databaseUrl.startsWith("file:")) {
    throw new Error("Local database lifecycle operations require a file: DATABASE_URL");
  }
  if (databaseUrl.startsWith("file::memory:")) {
    throw new Error("An in-memory database cannot be used for file-based backup or restore");
  }

  let filePath = databaseUrl.slice("file:".length);
  if (filePath.startsWith("//")) {
    const parsed = new URL(databaseUrl);
    if (parsed.hostname && parsed.hostname !== "localhost") {
      throw new Error("A file: DATABASE_URL must not name a remote host");
    }
    filePath = decodeFileUrlPath(parsed.pathname);
    // WHATWG file URLs represent a Windows drive as /C:/... .
    if (process.platform === "win32" && /^\/[a-zA-Z]:\//.test(filePath)) {
      filePath = filePath.slice(1);
    }
  } else {
    // Local libsql URLs sometimes carry query parameters. They are connection
    // options, not part of the filename.
    filePath = filePath.split(/[?#]/, 1)[0];
    filePath = decodeFileUrlPath(filePath);
  }

  if (!filePath || filePath === ":memory:") {
    throw new Error("DATABASE_URL does not identify a database file");
  }
  return path.resolve(filePath);
}

/**
 * Canonical filesystem roots for database lifecycle code. dataDir follows the
 * actual DATABASE_URL, while storage/scripts retain their independent EDMS_*
 * overrides and development defaults.
 */
export function resolveRuntimePaths(): RuntimePaths {
  const databaseUrl = resolveDatabaseUrl();
  const dbFile = resolveDatabaseFilePath(databaseUrl);
  return {
    databaseUrl,
    dbFile,
    dataDir: path.dirname(dbFile),
    storageDir: process.env.EDMS_STORAGE_DIR
      ? path.resolve(process.env.EDMS_STORAGE_DIR)
      : path.join(process.cwd(), "storage"),
    scriptsDir: process.env.EDMS_SCRIPTS_DIR
      ? path.resolve(process.env.EDMS_SCRIPTS_DIR)
      : path.join(process.cwd(), "scripts"),
  };
}

export function isPathInside(parent: string, candidate: string): boolean {
  const rel = path.relative(path.resolve(parent), path.resolve(candidate));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

export type RestorePart = "database" | "storage" | "scripts" | "config";

/**
 * Electron boot contract for dataDir/restore-pending.json (formatVersion 1):
 *
 * {
 *   "formatVersion": 1,
 *   "operationId": "<unique operation>",
 *   "createdAt": "<ISO timestamp>",
 *   "parts": ["database", "storage", "scripts", "config"],
 *   "stagingDir": "<dataDir>/restore-staging/<operationId>",
 *   "pendingDb": "<stagingDir>/database/edms.db" | null,
 *   "configPath": "<stagingDir>/config/env" | null
 * }
 *
 * `parts` is the complete selected-part list. Storage and scripts are rooted at
 * stagingDir/storage and stagingDir/scripts. When pendingDb is non-null, an
 * optional `${pendingDb}-wal` belongs to the same validated generation and must
 * be applied with it; a staged -shm is transient and is never authoritative.
 * Every manifest path is absolute and confined exactly as shown; boot must reject
 * any other path instead of copying/deleting it. The server is stopped before
 * application. Boot preserves rollback copies, resolves the live target from the
 * same DATABASE_URL/EDMS_DATA_DIR precedence (its filename need not be edms.db),
 * applies one generation, and removes the manifest only after all selected parts
 * succeed. A failed/incomplete journal blocks another restore rather than being
 * overwritten. No live edms.db, -wal, or -shm path appears in this contract.
 */
export interface RestorePendingManifest {
  formatVersion: 1;
  operationId: string;
  createdAt: string;
  parts: RestorePart[];
  stagingDir: string;
  pendingDb: string | null;
  configPath: string | null;
}

export class PendingRestoreError extends Error {}

export function restoreManifestPath(dataDir: string): string {
  return path.join(dataDir, "restore-pending.json");
}

export function restoreStagingRoot(dataDir: string): string {
  return path.join(dataDir, "restore-staging");
}

export function assertNoPendingRestore(dataDir: string): void {
  const legacyPending = [
    "edms.db.pending",
    "edms.db.pending-wal",
    "edms.db.pending-shm",
  ].some((name) => existsSync(path.join(dataDir, name)));
  if (existsSync(restoreManifestPath(dataDir)) || legacyPending) {
    throw new PendingRestoreError("A restore operation is already pending");
  }
  const root = restoreStagingRoot(dataDir);
  if (existsSync(root)) {
    if (!lstatSync(root).isDirectory() || lstatSync(root).isSymbolicLink()) {
      throw new PendingRestoreError("The restore staging root is unsafe");
    }
    if (readdirSync(root).length > 0) {
      throw new PendingRestoreError("An incomplete restore staging operation must be reviewed first");
    }
  }
}

export function createRestoreStaging(dataDir: string): { operationId: string; stagingDir: string } {
  assertNoPendingRestore(dataDir);
  const root = restoreStagingRoot(dataDir);
  mkdirSync(root, { recursive: true });
  if (lstatSync(root).isSymbolicLink() || !isPathInside(realpathSync(dataDir), realpathSync(root))) {
    throw new PendingRestoreError("The restore staging root escapes the data directory");
  }
  const operationId = `${Date.now()}-${randomBytes(8).toString("hex")}`;
  const stagingDir = path.join(root, operationId);
  mkdirSync(stagingDir, { recursive: false });
  return { operationId, stagingDir };
}

export function buildRestorePendingManifest(input: {
  dataDir: string;
  operationId: string;
  stagingDir: string;
  parts: RestorePart[];
  pendingDb?: boolean;
  config?: boolean;
}): RestorePendingManifest {
  const root = restoreStagingRoot(input.dataDir);
  if (path.dirname(input.stagingDir) !== root || path.basename(input.stagingDir) !== input.operationId) {
    throw new Error("Restore stagingDir is not confined to its operation directory");
  }
  if (Boolean(input.pendingDb) !== input.parts.includes("database") || Boolean(input.config) !== input.parts.includes("config")) {
    throw new Error("Restore manifest paths do not match the selected parts");
  }
  return {
    formatVersion: 1,
    operationId: input.operationId,
    createdAt: new Date().toISOString(),
    parts: [...input.parts],
    stagingDir: input.stagingDir,
    pendingDb: input.pendingDb ? path.join(input.stagingDir, "database", "edms.db") : null,
    configPath: input.config ? path.join(input.stagingDir, "config", "env") : null,
  };
}

export function publishRestorePendingManifest(dataDir: string, manifest: RestorePendingManifest): void {
  assertNoPendingRestoreExceptStaging(dataDir, manifest.stagingDir);
  const expected = buildRestorePendingManifest({
    dataDir,
    operationId: manifest.operationId,
    stagingDir: manifest.stagingDir,
    parts: manifest.parts,
    pendingDb: manifest.pendingDb !== null,
    config: manifest.configPath !== null,
  });
  if (manifest.pendingDb !== expected.pendingDb || manifest.configPath !== expected.configPath) {
    throw new Error("Restore manifest contains an unconfined path");
  }
  // Exclusive creation is the final race-safe guard against overwriting an operation.
  writeFileSync(restoreManifestPath(dataDir), `${JSON.stringify(manifest, null, 2)}\n`, {
    encoding: "utf8",
    flag: "wx",
  });
}

function assertNoPendingRestoreExceptStaging(dataDir: string, stagingDir: string): void {
  const manifest = restoreManifestPath(dataDir);
  const legacyPending = ["edms.db.pending", "edms.db.pending-wal", "edms.db.pending-shm"]
    .some((name) => existsSync(path.join(dataDir, name)));
  if (existsSync(manifest) || legacyPending) {
    throw new PendingRestoreError("A restore operation is already pending");
  }
  const root = restoreStagingRoot(dataDir);
  const unexpected = readdirSync(root).filter((name) => path.join(root, name) !== stagingDir);
  if (unexpected.length > 0) {
    throw new PendingRestoreError("Another restore staging operation is already pending");
  }
}

export function discardRestoreStaging(dataDir: string, stagingDir: string): void {
  const root = restoreStagingRoot(dataDir);
  if (path.dirname(stagingDir) !== root || !isPathInside(root, stagingDir)) {
    throw new Error("Refusing to clean a path outside restore staging");
  }
  if (!existsSync(stagingDir)) return;
  if (!existsSync(root) || lstatSync(root).isSymbolicLink() || !lstatSync(root).isDirectory()) {
    throw new Error("Refusing to clean through an unsafe restore staging root");
  }
  if (lstatSync(stagingDir).isSymbolicLink() || !lstatSync(stagingDir).isDirectory()) {
    throw new Error("Refusing to recursively clean a non-directory staging path");
  }
  const realRoot = realpathSync(root);
  const realStaging = realpathSync(stagingDir);
  if (
    !isPathInside(realpathSync(dataDir), realRoot) ||
    path.dirname(realStaging) !== realRoot
  ) {
    throw new Error("Refusing to clean a staging path that escapes the data directory");
  }
  rmSync(realStaging, { recursive: true, force: true });
}
