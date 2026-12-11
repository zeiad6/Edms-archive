"use strict";
/*
 * EDMS Electron shell — main process.
 *
 * The packaged application runs its Next standalone server as a child using
 * Electron's bundled Node. The only trusted renderer origin is the exact
 * loopback origin selected for this boot. A random loopback credential is
 * passed to the child only in its environment and attached only to that
 * child's EDMS-window traffic; it is never put in a URL or written to a log.
 *
 * Renderer threat model: contextIsolation:true, nodeIntegration:false and the
 * production sandbox are mandatory. The preload exposes window controls and a
 * remembered *username* operation only. OS keychain encryption protects that
 * username at rest; it cannot make arbitrary same-origin JavaScript trusted,
 * so no password decryption bridge exists.
 */

const { app, BrowserWindow, ipcMain, shell } = require("electron");
const { spawn } = require("child_process");
const http = require("http");
const fs = require("fs");
const path = require("path");
const net = require("net");
const crypto = require("crypto");
const { pathToFileURL } = require("url");
const { StringDecoder } = require("string_decoder");

// Session cookie name — MUST mirror SESSION_COOKIE in src/lib/session.ts.
const SESSION_COOKIE = "edms_uid";
const IS_DEV = !app.isPackaged;
const HOST = "127.0.0.1";
const LOOPBACK_TOKEN_HEADER = "x-edms-loopback-token";
const HEALTH_RESPONSE_LIMIT = 16 * 1024;
const CHILD_STOP_TIMEOUT_MS = 5_000;
const CHILD_KILL_TIMEOUT_MS = 1_500;

// Packaged boots always generate a fresh value and never trust an inherited
// token. Development may share an explicitly inherited token with its separate
// Next process; otherwise the generated value works with the normal token-less
// dev proxy. This value is never assigned to process.env by the main process.
const LOOPBACK_TOKEN = IS_DEV && process.env.EDMS_LOOPBACK_TOKEN
  ? process.env.EDMS_LOOPBACK_TOKEN
  : crypto.randomBytes(32).toString("base64url");

let serverProcess = null;
let win = null;
let activePort = null;
let isQuitting = false;
let pendingRestoreCompletion = null;
let activeAuthSecret = null;
const MAX_CHILD_LOG_BUFFER_CHARS = 64 * 1024;

function redactSensitiveLog(value) {
  let text = String(value);
  const secrets = new Set([LOOPBACK_TOKEN, activeAuthSecret, process.env.EDMS_LOOPBACK_TOKEN, process.env.AUTH_SECRET]);
  for (const secret of secrets) {
    if (typeof secret === "string" && secret.length >= 8) {
      text = text.split(secret).join("[redacted-secret]");
    }
  }
  return text
    .replace(/(\b(?:AUTH_SECRET|EDMS_LOOPBACK_TOKEN|PASSWORD|TOKEN|SECRET|SESSION|edms_uid)\b["']?\s*[:=]\s*["']?)[^\s,"'}\]]+/gi, "$1[redacted]")
    .replace(/(\b(?:proxy-)?authorization\s*[:=]\s*(?:bearer|basic)\s+)[^\s,"']+/gi, "$1[redacted]")
    .replace(/(\/\/)[^/\s:@]+:[^/\s@]+@/g, "$1[redacted-credentials]@");
}

/** Buffer child output through line boundaries so split secrets never reach a log sink. */
function createRedactedLogStream(write) {
  const decoder = new StringDecoder("utf8");
  let pending = "";
  let discarding = false;

  function emitCompleteLines() {
    let newline = pending.indexOf("\n");
    while (newline >= 0) {
      const line = pending.slice(0, newline + 1);
      pending = pending.slice(newline + 1);
      write(redactSensitiveLog(line));
      newline = pending.indexOf("\n");
    }
  }

  return {
    push(chunk) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      const text = decoder.write(bytes);
      if (discarding) {
        const newline = text.indexOf("\n");
        if (newline < 0) return;
        discarding = false;
        pending = text.slice(newline + 1);
      } else {
        pending += text;
      }
      emitCompleteLines();
      if (pending.length > MAX_CHILD_LOG_BUFFER_CHARS) {
        pending = "";
        discarding = true;
        write("[redacted incomplete log line dropped]\n");
      }
    },
    flush() {
      if (discarding) {
        decoder.end();
        pending = "";
        discarding = false;
        return;
      }
      pending += decoder.end();
      if (pending) write(redactSensitiveLog(pending));
      pending = "";
    },
  };
}

// These validators intentionally live in main.cjs: the packaging pipeline
// obfuscates and stages this file alone, so a runtime helper require would not
// be present in the shipped asar.
const APPROVED_EXTERNAL_HOSTS = new Set([
  "github.com",
  "www.github.com",
  "zeidexsoft.com",
  "www.zeidexsoft.com",
  "zeidexlink.zeidexsoft.com",
  "youtube.com",
  "www.youtube.com",
  "youtu.be",
  "tiktok.com",
  "www.tiktok.com",
]);

function loopbackOrigin(port) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new TypeError("invalid loopback port");
  }
  return `http://${HOST}:${port}`;
}

function parseUrl(value) {
  if (typeof value !== "string" || value.length === 0 || value.trim() !== value) return null;
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

function isExactLoopbackUrl(value, port) {
  const parsed = parseUrl(value);
  if (!parsed || !Number.isInteger(port)) return false;
  return (
    parsed.protocol === "http:" &&
    parsed.username === "" &&
    parsed.password === "" &&
    parsed.hostname === HOST &&
    parsed.port === String(port) &&
    parsed.host === `${HOST}:${port}` &&
    parsed.origin === loopbackOrigin(port)
  );
}

function validExternalHttpsUrl(parsed) {
  return Boolean(
    parsed &&
    parsed.protocol === "https:" &&
    parsed.username === "" &&
    parsed.password === "" &&
    (parsed.port === "" || parsed.port === "443")
  );
}

function isApprovedExternalUrl(value, configuredDonateUrl) {
  // Compatibility is intentionally this one literal address, not a mailto
  // scheme exception. Every other address, query and custom protocol is denied.
  if (value === "mailto:z30432981@gmail.com") return true;
  const parsed = parseUrl(value);
  if (!validExternalHttpsUrl(parsed)) return false;
  if (APPROVED_EXTERNAL_HOSTS.has(parsed.hostname)) return true;
  const donate = parseUrl(configuredDonateUrl);
  return Boolean(validExternalHttpsUrl(donate) && parsed.href === donate.href);
}

function isAuthorizedIpcEvent(event, expectedWebContents, port) {
  if (!event || !expectedWebContents || !event.senderFrame) return false;
  if (event.sender !== expectedWebContents) return false;
  if (event.senderFrame !== expectedWebContents.mainFrame) return false;
  if (typeof event.senderFrame.url !== "string" || event.senderFrame.url === "") return false;
  return isExactLoopbackUrl(event.senderFrame.url, port);
}

function isExpectedHealthIdentity(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const keys = Object.keys(value).sort((a, b) => a.localeCompare(b));
  return (
    keys.length === 2 &&
    keys[0] === "ok" &&
    keys[1] === "service" &&
    value.ok === true &&
    value.service === "edms-archive"
  );
}

// ---------------------------------------------------------------------------
// Constants & user-data redirection (asar payload is read-only, so all
// writable state lives in the OS userData folder).
// ---------------------------------------------------------------------------

function isPortable() {
  return Boolean(process.env.PORTABLE_EXECUTABLE_DIR);
}
function portableBase() {
  return process.env.PORTABLE_EXECUTABLE_DIR || path.dirname(app.getPath("exe"));
}
function baseUserData() {
  if (IS_DEV) return app.getPath("userData");
  if (isPortable()) return path.join(portableBase(), "edms-data");
  return app.getPath("userData");
}

function userDataDir() {
  const base = baseUserData();
  const dirs = {
    data: path.join(base, "data"),
    storage: path.join(base, "storage"),
    scripts: path.join(base, "scripts"),
  };
  for (const d of Object.values(dirs)) {
    fs.mkdirSync(d, { recursive: true });
  }
  return dirs;
}

// ---------------------------------------------------------------------------
// Startup diagnostics are best-effort and never intentionally include health
// response bodies or credentials. Redaction covers the active secrets, common
// credential fields, authorization headers and URL userinfo before either sink.
// ---------------------------------------------------------------------------
function logStartup(msg) {
  const line = `[${new Date().toISOString()}] ${redactSensitiveLog(msg)}`;
  try {
    console.log(line); // NOSONAR jssecurity:S8689 -- the complete line is redacted immediately above; do not bypass redactSensitiveLog.
  } catch { /* stdout closed — the file is the durable record */ }
  try {
    const dir = path.join(baseUserData(), "logs");
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, "startup.log"), line + "\n");
  } catch { /* diagnostics are best-effort */ }
}

// ---------------------------------------------------------------------------
// Per-install AUTH_SECRET.
//
// Packaged policy: a nonempty persisted value is authoritative and is reused
// byte-for-byte; an inherited nonempty AUTH_SECRET initializes the store only
// when no persisted value exists. Thus an installer/environment change cannot
// silently invalidate an ordinary upgraded install's sessions. Development
// retains the convenient inherited-environment override.
//
// New values are written without added whitespace through an exclusive random
// temporary file, fsync and atomic rename. Empty files may be repaired, but an
// existing nonempty value is never regenerated or replaced by this function.
// Unix mode 0600 is not represented as a Windows ACL guarantee.
// ---------------------------------------------------------------------------
function readExistingAuthSecret(file) {
  try {
    const stored = fs.readFileSync(file, "utf8");
    // Releases through v1.1.0 appended one LF to generated values and then
    // trimmed it when reading. Remove only that storage framing (never trim
    // the secret itself) so those ordinary upgrades keep the same HMAC key.
    const value = stored.endsWith("\r\n")
      ? stored.slice(0, -2)
      : stored.endsWith("\n")
        ? stored.slice(0, -1)
        : stored;
    return value.length > 0 ? value : null;
  } catch (err) {
    if (err && err.code === "ENOENT") return null;
    throw err;
  }
}

function preserveCleanupFailure(failure, cleanupError, message) {
  if (failure === null || failure === undefined) return new Error(message, { cause: cleanupError });
  if (typeof failure === "object") {
    if (!failure.cleanupError) failure.cleanupError = cleanupError;
    return failure;
  }
  const combined = new Error(message, { cause: failure });
  combined.cleanupError = cleanupError;
  return combined;
}

function persistAuthSecret(file, candidate) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tempFile = `${file}.${process.pid}.${crypto.randomBytes(12).toString("hex")}.tmp`;
  let fd = null;
  let renamed = false;
  let existingValue = null;
  let failure = null;
  try {
    fd = fs.openSync(tempFile, "wx", 0o600);
    fs.writeFileSync(fd, candidate, { encoding: "utf8" });
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;

    // Do not overwrite a value created by another launcher while the temporary
    // file was being written. The single-instance lock is the normal guard;
    // this second check also preserves an operator-installed secret.
    existingValue = readExistingAuthSecret(file);
    if (existingValue === null) {
      fs.renameSync(tempFile, file);
      renamed = true;
    }
  } catch (err) {
    failure = err;
  }
  if (fd !== null) {
    try { fs.closeSync(fd); } catch (err) {
      failure = preserveCleanupFailure(failure, err, "could not close an incomplete AUTH_SECRET temporary file");
    }
  }
  if (!renamed) {
    try { fs.unlinkSync(tempFile); } catch (err) {
      if (!err || err.code !== "ENOENT") {
        failure = preserveCleanupFailure(failure, err, "could not remove an incomplete AUTH_SECRET temporary file");
      }
    }
  }
  if (failure !== null) throw failure;
  if (existingValue !== null) return existingValue;

  const persisted = readExistingAuthSecret(file);
  if (persisted === null) throw new Error("AUTH_SECRET creation did not persist a value");
  return persisted;
}

function ensureAuthSecret() {
  const file = path.join(baseUserData(), "auth_secret");
  const persisted = readExistingAuthSecret(file);
  const inherited = typeof process.env.AUTH_SECRET === "string" && process.env.AUTH_SECRET.length > 0
    ? process.env.AUTH_SECRET
    : null;

  if (IS_DEV && inherited !== null) return inherited;
  if (persisted !== null) return persisted;

  const candidate = inherited || crypto.randomBytes(48).toString("base64url");
  try {
    return persistAuthSecret(file, candidate);
  } catch (err) {
    throw new Error("[main] could not persist per-install AUTH_SECRET: " + err.message);
  }
}

// ---------------------------------------------------------------------------
// Free-port selection. The token and authenticated health identity close the
// acceptance gap between releasing this probe socket and spawning Next.
// ---------------------------------------------------------------------------
function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, HOST, () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

// ---------------------------------------------------------------------------
// Offline restore, manifest formatVersion 1.
//
// Next is not running here. Live replacements use same-directory temporary
// files/directories and rename where the platform permits; no cross-filesystem
// atomicity is claimed. A durable journal and full rollback generation cover
// multi-file and multi-part crashes. Applied data remains recoverable until
// authenticated health proves that Next opened it successfully.
// ---------------------------------------------------------------------------
const RESTORE_PART_ORDER = ["database", "storage", "scripts", "config"];
const RESTORE_JOURNAL_STATES = new Set([
  "preparing",
  "backed-up",
  "applying",
  "applied",
  "rolling-back",
  "rollback-failed",
  "verified",
  "rolled-back",
]);
const RESTORE_MANIFEST_KEYS = [
  "configPath",
  "createdAt",
  "formatVersion",
  "operationId",
  "parts",
  "pendingDb",
  "stagingDir",
];
const RESTORE_JOURNAL_KEYS = [
  "appliedParts",
  "backups",
  "createdAt",
  "dataDir",
  "formatVersion",
  "history",
  "live",
  "manifest",
  "manifestHash",
  "operationId",
  "parts",
  "rollbackDir",
  "stagingDir",
  "state",
  "updatedAt",
];

function isPathInside(parent, candidate) {
  const relative = path.relative(path.resolve(parent), path.resolve(candidate));
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function pathsOverlap(first, second) {
  return isPathInside(first, second) || isPathInside(second, first);
}

function assertNoSymlinkPath(target, allowMissing = true) {
  const resolved = path.resolve(target);
  const root = path.parse(resolved).root;
  let current = root;
  const segments = path.relative(root, resolved).split(path.sep).filter(Boolean);
  for (const segment of segments) {
    current = path.join(current, segment);
    let stat;
    try {
      stat = fs.lstatSync(current);
    } catch (err) {
      if (allowMissing && err && err.code === "ENOENT") return resolved;
      throw err;
    }
    if (stat.isSymbolicLink()) throw new Error(`restore path contains a symlink: ${resolved}`);
    if (current !== resolved && !stat.isDirectory()) {
      throw new Error(`restore path has a non-directory ancestor: ${resolved}`);
    }
  }
  return resolved;
}

function assertRegularFile(file, allowMissing = false) {
  assertNoSymlinkPath(file, allowMissing);
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error(`not a regular file: ${file}`);
    return true;
  } catch (err) {
    if (allowMissing && err && err.code === "ENOENT") return false;
    throw err;
  }
}

function assertDirectory(directory, allowMissing = false) {
  assertNoSymlinkPath(directory, allowMissing);
  try {
    const stat = fs.lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error(`not a real directory: ${directory}`);
    return true;
  } catch (err) {
    if (allowMissing && err && err.code === "ENOENT") return false;
    throw err;
  }
}

function ensureDirectory(directory) {
  assertNoSymlinkPath(directory, true);
  fs.mkdirSync(directory, { recursive: true });
  assertDirectory(directory);
  fsyncDirectory(directory);
  fsyncDirectory(path.dirname(directory));
}

function assertDirectoryTreeSafe(directory) {
  assertDirectory(directory);
  const entries = fs.readdirSync(directory, { withFileTypes: true });
  for (const entry of entries) {
    const target = path.join(directory, entry.name);
    const stat = fs.lstatSync(target);
    if (stat.isSymbolicLink() || (!stat.isFile() && !stat.isDirectory())) {
      throw new Error(`restore directory contains a symlink or special entry: ${target}`);
    }
    if (stat.isDirectory()) assertDirectoryTreeSafe(target);
  }
}

function fsyncDirectory(directory) {
  let fd = null;
  try {
    fd = fs.openSync(directory, "r");
    fs.fsyncSync(fd);
  } catch (err) {
    // Windows does not generally permit fsync on a directory handle. The file
    // itself was still fsynced before rename; durability is not claimed beyond
    // what the host filesystem provides.
    if (process.platform !== "win32") throw err;
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

function removeFileIfExists(file) {
  if (!assertRegularFile(file, true)) return;
  fs.unlinkSync(file);
  fsyncDirectory(path.dirname(file));
}

function removeTreeIfExists(target) {
  assertNoSymlinkPath(target, true);
  let stat;
  try {
    stat = fs.lstatSync(target);
  } catch (err) {
    if (err && err.code === "ENOENT") return;
    throw err;
  }
  if (stat.isSymbolicLink()) throw new Error(`refusing to remove restore symlink: ${target}`);
  if (stat.isDirectory()) assertDirectoryTreeSafe(target);
  else if (!stat.isFile()) throw new Error(`refusing to remove special restore path: ${target}`);
  fs.rmSync(target, { recursive: stat.isDirectory(), force: false });
  fsyncDirectory(path.dirname(target));
}

function pruneEmptyDirectory(directory) {
  assertNoSymlinkPath(directory, true);
  try {
    fs.rmdirSync(directory);
    fsyncDirectory(path.dirname(directory));
  } catch (err) {
    if (!err || !["ENOENT", "ENOTEMPTY", "EEXIST"].includes(err.code)) throw err;
  }
}

function copyFileAtomic(source, destination, tag, replace = false) {
  if (!/^[A-Za-z0-9._-]+$/.test(tag)) throw new Error("invalid restore temporary-file tag");
  assertRegularFile(source);
  const parent = path.dirname(destination);
  ensureDirectory(parent);
  assertNoSymlinkPath(destination, true);
  if (assertRegularFile(destination, true) && !replace) {
    throw new Error(`restore destination already exists: ${destination}`);
  }
  const temporary = `${destination}.${tag}.tmp`;
  removeFileIfExists(temporary);
  try {
    fs.copyFileSync(source, temporary, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(temporary, fs.statSync(source).mode);
    const fd = fs.openSync(temporary, "r");
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(temporary, destination);
    fsyncDirectory(parent);
  } catch (err) {
    try { removeFileIfExists(temporary); } catch { /* preserve artifacts for recovery */ }
    throw err;
  }
}

function copyDirectoryGeneration(source, destination) {
  assertDirectoryTreeSafe(source);
  assertNoSymlinkPath(destination, true);
  fs.mkdirSync(destination, { recursive: false });
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    const from = path.join(source, entry.name);
    const to = path.join(destination, entry.name);
    const stat = fs.lstatSync(from);
    if (stat.isSymbolicLink()) throw new Error(`restore source contains a symlink: ${from}`);
    if (stat.isDirectory()) copyDirectoryGeneration(from, to);
    else if (stat.isFile()) {
      fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
      fs.chmodSync(to, stat.mode);
      const fd = fs.openSync(to, "r");
      try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    } else {
      throw new Error(`restore source contains a special file: ${from}`);
    }
  }
  // Rollback data is fsynced before the journal may call it complete, and live
  // directory replacements are fsynced before their rename.
  fsyncDirectory(destination);
}

function directorySwapPaths(target, operationId, phase) {
  const prefix = path.join(path.dirname(target), `.${path.basename(target)}.restore-${operationId}-${phase}`);
  return { oldPath: `${prefix}-old`, newPath: `${prefix}-new` };
}

function installDirectoryFromCopy(source, target, operationId, phase) {
  const { oldPath, newPath } = directorySwapPaths(target, operationId, phase);
  if (phase === "rollback") {
    removeTreeIfExists(oldPath);
    removeTreeIfExists(newPath);
  } else {
    if (fs.existsSync(oldPath) || fs.existsSync(newPath)) {
      throw new Error(`restore swap temporary directory already exists for ${target}`);
    }
  }
  ensureDirectory(path.dirname(target));
  copyDirectoryGeneration(source, newPath);
  if (assertDirectory(target, true)) fs.renameSync(target, oldPath);
  fs.renameSync(newPath, target);
  fsyncDirectory(path.dirname(target));
}

function hashFile(file) {
  assertRegularFile(file);
  const hash = crypto.createHash("sha256");
  const fd = fs.openSync(file, "r");
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  try {
    let bytes;
    do {
      bytes = fs.readSync(fd, buffer, 0, buffer.length, null);
      if (bytes > 0) hash.update(buffer.subarray(0, bytes));
    } while (bytes > 0);
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest("hex");
}

function assertSameFile(first, second) {
  if (fs.statSync(first).size !== fs.statSync(second).size || hashFile(first) !== hashFile(second)) {
    throw new Error(`restored file verification failed: ${second}`);
  }
}

function assertSameDirectory(first, second) {
  assertDirectoryTreeSafe(first);
  assertDirectoryTreeSafe(second);
  const firstEntries = fs.readdirSync(first).sort();
  const secondEntries = fs.readdirSync(second).sort();
  if (JSON.stringify(firstEntries) !== JSON.stringify(secondEntries)) {
    throw new Error(`restored directory entries differ: ${second}`);
  }
  for (const name of firstEntries) {
    const a = path.join(first, name);
    const b = path.join(second, name);
    const aStat = fs.lstatSync(a);
    const bStat = fs.lstatSync(b);
    if (aStat.isDirectory() !== bStat.isDirectory()) {
      throw new Error(`restored directory entry types differ: ${b}`);
    }
    if (aStat.isDirectory()) assertSameDirectory(a, b);
    else assertSameFile(a, b);
  }
}

function resolveDatabaseFilePath(databaseUrl, fallbackDataDir) {
  if (!databaseUrl) return path.join(path.resolve(fallbackDataDir), "edms.db");
  if (!databaseUrl.startsWith("file:") || databaseUrl.startsWith("file::memory:")) {
    throw new Error("restore requires a file-backed DATABASE_URL");
  }
  let filePath = databaseUrl.slice("file:".length);
  if (filePath.startsWith("//")) {
    const parsed = new URL(databaseUrl);
    if (parsed.hostname && parsed.hostname !== "localhost") {
      throw new Error("restore DATABASE_URL must not name a remote host");
    }
    filePath = decodeURIComponent(parsed.pathname);
    if (process.platform === "win32" && /^\/[a-zA-Z]:\//.test(filePath)) filePath = filePath.slice(1);
  } else {
    filePath = decodeURIComponent(filePath.split(/[?#]/, 1)[0]);
  }
  if (!filePath || filePath === ":memory:") throw new Error("DATABASE_URL has no database filename");
  return path.resolve(filePath);
}

function restoreRuntime(dataDir, overrides = {}) {
  const resolvedDataDir = path.resolve(dataDir);
  const dbFile = path.resolve(overrides.dbFile || resolveDatabaseFilePath(
    process.env.DATABASE_URL,
    process.env.EDMS_DATA_DIR || resolvedDataDir
  ));
  if (path.dirname(dbFile) !== resolvedDataDir) {
    throw new Error("live database must be a direct child of the manifest dataDir");
  }
  const defaultRuntimeBase = IS_DEV ? process.cwd() : baseUserData();
  const storageDir = path.resolve(overrides.storageDir || process.env.EDMS_STORAGE_DIR || path.join(defaultRuntimeBase, "storage"));
  const scriptsDir = path.resolve(overrides.scriptsDir || process.env.EDMS_SCRIPTS_DIR || path.join(defaultRuntimeBase, "scripts"));
  const configFile = IS_DEV
    ? path.resolve(overrides.configFile || path.join(process.cwd(), ".env"))
    : null;
  return { dataDir: resolvedDataDir, dbFile, storageDir, scriptsDir, configFile };
}

function exactObjectKeys(value, keys) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const actual = Object.keys(value).sort((a, b) => a.localeCompare(b));
  return actual.length === keys.length && actual.every((key, index) => key === keys[index]);
}

function validateRestoreManifest(manifest, runtime) {
  if (!exactObjectKeys(manifest, RESTORE_MANIFEST_KEYS) || manifest.formatVersion !== 1) {
    throw new Error("invalid formatVersion 1 restore manifest shape");
  }
  if (
    typeof manifest.operationId !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(manifest.operationId)
  ) {
    throw new Error("invalid restore operationId");
  }
  if (
    typeof manifest.createdAt !== "string" ||
    new Date(manifest.createdAt).toISOString() !== manifest.createdAt
  ) {
    throw new Error("invalid restore createdAt timestamp");
  }
  if (!Array.isArray(manifest.parts) || manifest.parts.length === 0) {
    throw new Error("restore manifest selects no parts");
  }
  const selected = new Set(manifest.parts);
  if (
    selected.size !== manifest.parts.length ||
    Array.from(manifest.parts).some((part) => !RESTORE_PART_ORDER.includes(part))
  ) {
    throw new Error("restore manifest has duplicate or unsupported parts");
  }

  const stagingDir = path.join(runtime.dataDir, "restore-staging", manifest.operationId);
  // All comparisons are lexical and exact. In packaged mode configPath is not
  // resolved, stated, read, copied or deleted: config is ignored at this point.
  if (manifest.stagingDir !== stagingDir || !path.isAbsolute(manifest.stagingDir)) {
    throw new Error("restore stagingDir escapes its operation directory");
  }
  const expectedDb = selected.has("database") ? path.join(stagingDir, "database", "edms.db") : null;
  const expectedConfig = selected.has("config") ? path.join(stagingDir, "config", "env") : null;
  if (manifest.pendingDb !== expectedDb) throw new Error("restore pendingDb does not match the selected generation");
  if (manifest.configPath !== expectedConfig) throw new Error("restore configPath does not match the selected generation");
  const parts = RESTORE_PART_ORDER.filter((part) => selected.has(part) && (IS_DEV || part !== "config"));
  return { operationId: manifest.operationId, stagingDir, parts };
}

function readJsonFile(file, maximumBytes) {
  assertRegularFile(file);
  if (fs.statSync(file).size > maximumBytes) throw new Error(`restore JSON is too large: ${file}`);
  const raw = fs.readFileSync(file, "utf8");
  if (Buffer.byteLength(raw, "utf8") > maximumBytes) throw new Error(`restore JSON is too large: ${file}`);
  return { raw, value: JSON.parse(raw) };
}

function hashRestoreText(raw) {
  return crypto.createHash("sha256").update(raw, "utf8").digest("hex");
}

function readPendingManifest(runtime) {
  const file = path.join(runtime.dataDir, "restore-pending.json");
  if (!assertRegularFile(file, true)) return null;
  const { raw, value } = readJsonFile(file, 64 * 1024);
  const validated = validateRestoreManifest(value, runtime);
  return { file, raw, manifest: value, hash: hashRestoreText(raw), ...validated };
}

function restoreJournalFile(dataDir) {
  return path.join(dataDir, "restore-journal.json");
}

function writeRestoreJournal(journal) {
  journal.updatedAt = new Date().toISOString();
  const file = restoreJournalFile(journal.dataDir);
  const temporary = `${file}.tmp`;
  ensureDirectory(journal.dataDir);
  removeFileIfExists(temporary);
  try {
    const fd = fs.openSync(temporary, "wx", 0o600);
    try {
      fs.writeFileSync(fd, `${JSON.stringify(journal, null, 2)}\n`, { encoding: "utf8" });
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temporary, file);
    fsyncDirectory(journal.dataDir);
  } catch (err) {
    try { removeFileIfExists(temporary); } catch { /* preserve the failed journal artifact */ }
    throw err;
  }
}

function transitionRestoreJournal(journal, state) {
  if (!RESTORE_JOURNAL_STATES.has(state)) throw new Error("invalid restore journal transition");
  const history = [...journal.history, { state, at: new Date().toISOString() }];
  if (history.length > 64) throw new Error("restore journal history is unbounded");
  // Do not advance the in-memory state until the durable rename succeeds. A
  // failed transition therefore cannot disguise how far live mutation got.
  const next = Object.assign(Object.create(null), journal, { state, history });
  writeRestoreJournal(next);
  journal.state = state;
  journal.history = history;
  journal.updatedAt = next.updatedAt;
}

function emptyBackupRecord(part) {
  return part === "database"
    ? { complete: false, mainExists: false, walExists: false }
    : { complete: false, exists: false };
}

function validateBackupRecord(part, record, requireComplete) {
  const keys = part === "database" ? ["complete", "mainExists", "walExists"] : ["complete", "exists"];
  if (!exactObjectKeys(record, keys)) throw new Error(`invalid ${part} rollback record`);
  for (const key of keys) if (typeof record[key] !== "boolean") throw new Error(`invalid ${part} rollback flags`);
  if (requireComplete && !record.complete) throw new Error(`${part} rollback copy is incomplete`);
}

function validateRestoreJournal(journal, runtime, currentManifest = null) {
  if (!exactObjectKeys(journal, RESTORE_JOURNAL_KEYS) || journal.formatVersion !== 1) {
    throw new Error("invalid restore recovery journal shape");
  }
  const manifestInfo = validateRestoreManifest(journal.manifest, runtime);
  if (
    journal.operationId !== manifestInfo.operationId ||
    journal.dataDir !== runtime.dataDir ||
    journal.stagingDir !== manifestInfo.stagingDir ||
    journal.rollbackDir !== path.join(runtime.dataDir, "restore-rollback", manifestInfo.operationId) ||
    typeof journal.manifestHash !== "string" ||
    !/^[a-f0-9]{64}$/.test(journal.manifestHash)
  ) {
    throw new Error("restore journal paths or operation identity are invalid");
  }
  if (!exactObjectKeys(journal.live, ["configFile", "dbFile", "scriptsDir", "storageDir"])) {
    throw new Error("restore journal live-target shape is invalid");
  }
  if (
    journal.live.dbFile !== runtime.dbFile ||
    journal.live.storageDir !== runtime.storageDir ||
    journal.live.scriptsDir !== runtime.scriptsDir ||
    journal.live.configFile !== runtime.configFile
  ) {
    throw new Error("restore journal live targets no longer match this installation");
  }
  if (
    !Array.isArray(journal.parts) ||
    JSON.stringify(journal.parts) !== JSON.stringify(manifestInfo.parts) ||
    !RESTORE_JOURNAL_STATES.has(journal.state) ||
    !Array.isArray(journal.appliedParts) ||
    new Set(journal.appliedParts).size !== journal.appliedParts.length ||
    Array.from(journal.appliedParts).some((part) => !manifestInfo.parts.includes(part)) ||
    !exactObjectKeys(journal.backups, [...manifestInfo.parts].sort((a, b) => a.localeCompare(b)))
  ) {
    throw new Error("restore journal selected-part state is invalid");
  }
  const preparing = journal.state === "preparing";
  for (const part of manifestInfo.parts) {
    validateBackupRecord(part, journal.backups[part], !preparing);
  }
  if (
    !Array.isArray(journal.history) ||
    journal.history.length === 0 ||
    journal.history.length > 64 ||
    journal.history.some((entry) =>
      !exactObjectKeys(entry, ["at", "state"]) ||
      !RESTORE_JOURNAL_STATES.has(entry.state) ||
      typeof entry.at !== "string" ||
      !Number.isFinite(Date.parse(entry.at))
    ) ||
    journal.history[journal.history.length - 1].state !== journal.state ||
    typeof journal.createdAt !== "string" ||
    !Number.isFinite(Date.parse(journal.createdAt)) ||
    typeof journal.updatedAt !== "string" ||
    !Number.isFinite(Date.parse(journal.updatedAt))
  ) {
    throw new Error("restore journal history is invalid");
  }
  if (currentManifest) {
    if (
      currentManifest.operationId !== journal.operationId ||
      currentManifest.hash !== journal.manifestHash ||
      JSON.stringify(currentManifest.manifest) !== JSON.stringify(journal.manifest)
    ) {
      throw new Error("restore manifest does not match its recovery journal");
    }
  }
  return journal;
}

function readRestoreJournal(runtime, currentManifest = null) {
  const file = restoreJournalFile(runtime.dataDir);
  if (!assertRegularFile(file, true)) return null;
  const { value } = readJsonFile(file, 256 * 1024);
  return validateRestoreJournal(value, runtime, currentManifest);
}

function validateRestoreTargets(runtime, parts) {
  assertDirectory(runtime.dataDir);
  if (parts.includes("database")) {
    assertRegularFile(runtime.dbFile, true);
    assertRegularFile(`${runtime.dbFile}-wal`, true);
    assertRegularFile(`${runtime.dbFile}-shm`, true);
  }
  const directoryParts = parts.filter((part) => part === "storage" || part === "scripts");
  if (directoryParts.includes("storage")) assertDirectory(runtime.storageDir, true);
  if (directoryParts.includes("scripts")) assertDirectory(runtime.scriptsDir, true);
  if (directoryParts.length > 0) {
    for (const part of directoryParts) {
      const target = part === "storage" ? runtime.storageDir : runtime.scriptsDir;
      if (pathsOverlap(target, runtime.dataDir)) {
        throw new Error(`${part} live directory must not overlap restore metadata in dataDir`);
      }
    }
    if (directoryParts.length === 2 && pathsOverlap(runtime.storageDir, runtime.scriptsDir)) {
      throw new Error("storage and scripts live directories must not overlap");
    }
  }
  if (parts.includes("config")) {
    if (!IS_DEV || !runtime.configFile) throw new Error("config restore is only supported in development");
    if (pathsOverlap(runtime.configFile, path.join(runtime.dataDir, "restore-staging")) ||
        pathsOverlap(runtime.configFile, path.join(runtime.dataDir, "restore-rollback"))) {
      throw new Error("config target overlaps restore artifacts");
    }
    assertRegularFile(runtime.configFile, true);
  }
}

function validateStagedGeneration(manifest, runtime) {
  // Do not recursively inspect an ignored packaged config tree. Each selected
  // active part is validated separately below; the operation root itself must
  // still be a real confined directory.
  assertDirectory(manifest.stagingDir);
  const realData = fs.realpathSync(runtime.dataDir);
  const realRoot = fs.realpathSync(path.join(runtime.dataDir, "restore-staging"));
  const realStaging = fs.realpathSync(manifest.stagingDir);
  if (!isPathInside(realData, realRoot) || path.dirname(realStaging) !== realRoot) {
    throw new Error("restore staging realpath escapes dataDir");
  }
  for (const part of manifest.parts) {
    if (part === "database") {
      assertDirectoryTreeSafe(path.join(manifest.stagingDir, "database"));
      assertRegularFile(manifest.manifest.pendingDb);
      assertRegularFile(`${manifest.manifest.pendingDb}-wal`, true);
      // SHM is transient and never authoritative, but an existing staged entry
      // must still be a regular non-symlink file.
      assertRegularFile(`${manifest.manifest.pendingDb}-shm`, true);
    } else if (part === "storage" || part === "scripts") {
      assertDirectoryTreeSafe(path.join(manifest.stagingDir, part));
    } else if (part === "config" && IS_DEV) {
      // Packaged config was removed from active parts before any stat/read of
      // manifest.configPath, so an ignored config cannot become a filesystem op.
      assertRegularFile(manifest.manifest.configPath);
    }
  }
}

function createRestoreJournal(manifest, runtime) {
  const now = new Date().toISOString();
  const backups = Object.create(null);
  for (const part of manifest.parts) backups[part] = emptyBackupRecord(part);
  const journal = {
    formatVersion: 1,
    operationId: manifest.operationId,
    manifest: manifest.manifest,
    manifestHash: manifest.hash,
    state: "preparing",
    dataDir: runtime.dataDir,
    stagingDir: manifest.stagingDir,
    rollbackDir: path.join(runtime.dataDir, "restore-rollback", manifest.operationId),
    live: {
      dbFile: runtime.dbFile,
      storageDir: runtime.storageDir,
      scriptsDir: runtime.scriptsDir,
      configFile: runtime.configFile,
    },
    parts: [...manifest.parts],
    backups,
    appliedParts: [],
    createdAt: now,
    updatedAt: now,
    history: [{ state: "preparing", at: now }],
  };
  if (fs.existsSync(journal.rollbackDir)) throw new Error("rollback directory already exists for this operation");
  writeRestoreJournal(journal);
  return journal;
}

function backupDirectoryPart(journal, part, source) {
  const record = journal.backups[part];
  record.exists = assertDirectory(source, true);
  if (record.exists) assertDirectoryTreeSafe(source);
  writeRestoreJournal(journal);
  const destination = path.join(journal.rollbackDir, part);
  const temporary = `${destination}.tmp`;
  if (record.exists) {
    removeTreeIfExists(temporary);
    copyDirectoryGeneration(source, temporary);
    fs.renameSync(temporary, destination);
    fsyncDirectory(journal.rollbackDir);
  }
  record.complete = true;
  writeRestoreJournal(journal);
}

function backupLiveGeneration(journal, runtime) {
  ensureDirectory(journal.rollbackDir);
  for (const part of journal.parts) {
    if (part === "database") {
      const record = journal.backups.database;
      const backupDir = path.join(journal.rollbackDir, "database");
      const backupDb = path.join(backupDir, "current.db");
      const backupWal = `${backupDb}-wal`;
      record.mainExists = assertRegularFile(runtime.dbFile, true);
      record.walExists = assertRegularFile(`${runtime.dbFile}-wal`, true);
      writeRestoreJournal(journal);
      if (record.mainExists) copyFileAtomic(runtime.dbFile, backupDb, `${journal.operationId}-backup-main`);
      if (record.walExists) copyFileAtomic(`${runtime.dbFile}-wal`, backupWal, `${journal.operationId}-backup-wal`);
      record.complete = true;
      writeRestoreJournal(journal);
    } else if (part === "storage" || part === "scripts") {
      backupDirectoryPart(journal, part, part === "storage" ? runtime.storageDir : runtime.scriptsDir);
    } else if (part === "config") {
      const record = journal.backups.config;
      record.exists = assertRegularFile(runtime.configFile, true);
      writeRestoreJournal(journal);
      if (record.exists) {
        copyFileAtomic(
          runtime.configFile,
          path.join(journal.rollbackDir, "config", "env"),
          `${journal.operationId}-backup-config`
        );
      }
      record.complete = true;
      writeRestoreJournal(journal);
    }
  }
  transitionRestoreJournal(journal, "backed-up");
}

function markRestorePartApplied(journal, part) {
  if (!journal.appliedParts.includes(part)) journal.appliedParts.push(part);
  writeRestoreJournal(journal);
}

function applyStagedGeneration(journal, runtime) {
  transitionRestoreJournal(journal, "applying");
  for (const part of journal.parts) {
    if (part === "database") {
      copyFileAtomic(journal.manifest.pendingDb, runtime.dbFile, `${journal.operationId}-apply-main`, true);
      if (assertRegularFile(`${journal.manifest.pendingDb}-wal`, true)) {
        copyFileAtomic(`${journal.manifest.pendingDb}-wal`, `${runtime.dbFile}-wal`, `${journal.operationId}-apply-wal`, true);
      } else {
        removeFileIfExists(`${runtime.dbFile}-wal`);
      }
      removeFileIfExists(`${runtime.dbFile}-shm`);
    } else if (part === "storage" || part === "scripts") {
      installDirectoryFromCopy(
        path.join(journal.stagingDir, part),
        part === "storage" ? runtime.storageDir : runtime.scriptsDir,
        journal.operationId,
        "apply"
      );
    } else if (part === "config") {
      copyFileAtomic(journal.manifest.configPath, runtime.configFile, `${journal.operationId}-apply-config`, true);
    }
    markRestorePartApplied(journal, part);
  }
  transitionRestoreJournal(journal, "applied");
}

function restoreOldGeneration(journal, runtime) {
  transitionRestoreJournal(journal, "rolling-back");
  for (const part of journal.parts) {
    const record = journal.backups[part];
    if (part === "database") {
      const backupDb = path.join(journal.rollbackDir, "database", "current.db");
      if (record.mainExists) {
        copyFileAtomic(backupDb, runtime.dbFile, `${journal.operationId}-rollback-main`, true);
      } else {
        removeFileIfExists(runtime.dbFile);
      }
      if (record.walExists) {
        copyFileAtomic(`${backupDb}-wal`, `${runtime.dbFile}-wal`, `${journal.operationId}-rollback-wal`, true);
      } else {
        removeFileIfExists(`${runtime.dbFile}-wal`);
      }
      removeFileIfExists(`${runtime.dbFile}-shm`);
    } else if (part === "storage" || part === "scripts") {
      const target = part === "storage" ? runtime.storageDir : runtime.scriptsDir;
      if (record.exists) {
        installDirectoryFromCopy(path.join(journal.rollbackDir, part), target, journal.operationId, "rollback");
      } else {
        removeTreeIfExists(target);
      }
    } else if (part === "config") {
      if (record.exists) {
        copyFileAtomic(
          path.join(journal.rollbackDir, "config", "env"),
          runtime.configFile,
          `${journal.operationId}-rollback-config`,
          true
        );
      } else {
        removeFileIfExists(runtime.configFile);
      }
    }
  }
}

function verifyOldGeneration(journal, runtime) {
  for (const part of journal.parts) {
    const record = journal.backups[part];
    if (part === "database") {
      const backupDb = path.join(journal.rollbackDir, "database", "current.db");
      if (record.mainExists) assertSameFile(backupDb, runtime.dbFile);
      else if (assertRegularFile(runtime.dbFile, true)) throw new Error("rollback database was not removed");
      if (record.walExists) assertSameFile(`${backupDb}-wal`, `${runtime.dbFile}-wal`);
      else if (assertRegularFile(`${runtime.dbFile}-wal`, true)) throw new Error("rollback WAL was not removed");
      if (assertRegularFile(`${runtime.dbFile}-shm`, true)) throw new Error("rollback SHM was not removed");
    } else if (part === "storage" || part === "scripts") {
      const target = part === "storage" ? runtime.storageDir : runtime.scriptsDir;
      if (record.exists) assertSameDirectory(path.join(journal.rollbackDir, part), target);
      else if (fs.existsSync(target)) throw new Error(`rollback directory was not removed: ${target}`);
    } else if (part === "config") {
      if (record.exists) assertSameFile(path.join(journal.rollbackDir, "config", "env"), runtime.configFile);
      else if (assertRegularFile(runtime.configFile, true)) throw new Error("rollback config was not removed");
    }
  }
}

function cleanupRestoreOperation(journal, runtime) {
  // Establish that the still-visible manifest is this exact generation before
  // deleting any staged or rollback data. A different publication is preserved.
  const manifestFile = path.join(runtime.dataDir, "restore-pending.json");
  const manifestPresent = assertRegularFile(manifestFile, true);
  if (manifestPresent) {
    if (fs.statSync(manifestFile).size > 64 * 1024) {
      throw new Error("refusing to remove an oversized or different restore manifest");
    }
    const currentRaw = fs.readFileSync(manifestFile, "utf8");
    if (hashRestoreText(currentRaw) !== journal.manifestHash) {
      throw new Error("refusing to remove a different pending-restore manifest");
    }
  }

  for (const part of journal.parts) {
    if (part === "storage" || part === "scripts") {
      const target = part === "storage" ? runtime.storageDir : runtime.scriptsDir;
      for (const phase of ["apply", "rollback"]) {
        const paths = directorySwapPaths(target, journal.operationId, phase);
        removeTreeIfExists(paths.newPath);
        removeTreeIfExists(paths.oldPath);
      }
    }
  }
  if (journal.parts.includes("database")) {
    for (const phase of ["apply", "rollback"]) {
      removeFileIfExists(`${runtime.dbFile}.${journal.operationId}-${phase}-main.tmp`);
      removeFileIfExists(`${runtime.dbFile}-wal.${journal.operationId}-${phase}-wal.tmp`);
    }
  }
  if (journal.parts.includes("config") && runtime.configFile) {
    for (const phase of ["apply", "rollback"]) {
      removeFileIfExists(`${runtime.configFile}.${journal.operationId}-${phase}-config.tmp`);
    }
  }

  removeTreeIfExists(journal.stagingDir);
  pruneEmptyDirectory(path.join(runtime.dataDir, "restore-staging"));

  if (manifestPresent) removeFileIfExists(manifestFile);
  removeTreeIfExists(journal.rollbackDir);
  pruneEmptyDirectory(path.join(runtime.dataDir, "restore-rollback"));
  // The journal is removed last so every earlier cleanup step is resumable.
  removeFileIfExists(`${restoreJournalFile(runtime.dataDir)}.tmp`);
  removeFileIfExists(restoreJournalFile(runtime.dataDir));
}

function rollbackFailure(journal, cause) {
  try { transitionRestoreJournal(journal, "rollback-failed"); } catch { /* preserve all artifacts */ }
  const failure = new Error(
    "RESTORE ROLLBACK FAILED: Next was not started. Preserve restore-pending.json, restore-journal.json, restore-staging and restore-rollback for offline recovery; do not delete or retry over these artifacts."
  );
  failure.code = "EDMS_RESTORE_ROLLBACK_FAILED";
  failure.cause = cause;
  return failure;
}

function recoverInterruptedRestore(journal, runtime) {
  if (journal.state === "rollback-failed") throw rollbackFailure(journal, new Error("previous rollback failed"));
  if (journal.state === "preparing") {
    throw new Error("restore stopped before rollback copies were complete; live data was not intentionally modified and all artifacts were preserved");
  }
  try {
    restoreOldGeneration(journal, runtime);
    verifyOldGeneration(journal, runtime);
    transitionRestoreJournal(journal, "rolled-back");
  } catch (err) {
    throw rollbackFailure(journal, err);
  }
  cleanupRestoreOperation(journal, runtime);
  const failure = new Error("pending restore was interrupted; the complete previous generation was restored and verified. Restart EDMS to use the old generation.");
  failure.code = "EDMS_PENDING_RESTORE_FAILED";
  throw failure;
}

function applyPendingRestore(dataDir, overrides = {}) {
  try {
    if (!childHasExited(serverProcess)) {
      throw new Error("refusing restore while the Next child is running");
    }
    const runtime = restoreRuntime(dataDir, overrides);
    const manifest = readPendingManifest(runtime);
    const journal = readRestoreJournal(runtime, manifest);

    if (journal) {
      validateRestoreTargets(runtime, journal.parts);
      if (journal.state === "verified") {
        cleanupRestoreOperation(journal, runtime);
        return null;
      }
      if (journal.state === "rolled-back") {
        cleanupRestoreOperation(journal, runtime);
        const failure = new Error("previous generation rollback is complete; restart EDMS");
        failure.code = "EDMS_PENDING_RESTORE_FAILED";
        throw failure;
      }
      recoverInterruptedRestore(journal, runtime);
      throw new Error("unreachable restore recovery state");
    }
    if (!manifest) return null;

    validateRestoreTargets(runtime, manifest.parts);
    validateStagedGeneration(manifest, runtime);
    const created = createRestoreJournal(manifest, runtime);
    try {
      backupLiveGeneration(created, runtime);
      applyStagedGeneration(created, runtime);
      return { dataDir: runtime.dataDir, operationId: created.operationId, overrides };
    } catch (err) {
      let durable;
      try {
        durable = readRestoreJournal(runtime, manifest);
      } catch (journalError) {
        throw rollbackFailure(created, journalError);
      }
      if (!durable) {
        if (created.state === "preparing") throw err;
        throw rollbackFailure(created, new Error("recovery journal disappeared after live mutation began"));
      }
      if (durable.state === "preparing") throw err;
      recoverInterruptedRestore(durable, runtime);
      throw err;
    }
  } catch (err) {
    if (err && (err.code === "EDMS_PENDING_RESTORE_FAILED" || err.code === "EDMS_RESTORE_ROLLBACK_FAILED")) {
      throw err;
    }
    const failure = new Error(`Pending restore could not be applied; Next was not started: ${err.message}`);
    failure.code = "EDMS_PENDING_RESTORE_FAILED";
    failure.cause = err;
    throw failure;
  }
}

function completePendingRestoreAfterOpen(completion) {
  if (!completion) return;
  try {
    const runtime = restoreRuntime(completion.dataDir, completion.overrides);
    const journal = readRestoreJournal(runtime);
    if (!journal || journal.operationId !== completion.operationId || journal.state !== "applied") {
      throw new Error("post-open restore journal is missing or not in applied state");
    }
    transitionRestoreJournal(journal, "verified");
    cleanupRestoreOperation(journal, runtime);
  } catch (err) {
    const failure = new Error(`restored data opened, but success cleanup/verification did not complete: ${err.message}`);
    failure.code = "EDMS_PENDING_RESTORE_FAILED";
    failure.cause = err;
    throw failure;
  }
}

// ---------------------------------------------------------------------------
// Authenticated health requests.
// ---------------------------------------------------------------------------
function requestHealth(port, { method = "GET", action = null, timeoutMs = 1500 } = {}) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      err ? reject(err) : resolve(value);
    };

    const body = action === null ? null : JSON.stringify({ action });
    const headers = {
      Accept: "application/json",
      [LOOPBACK_TOKEN_HEADER]: LOOPBACK_TOKEN,
    };
    if (body !== null) {
      headers["Content-Type"] = "application/json";
      headers["Content-Length"] = String(Buffer.byteLength(body));
    }

    const req = http.request(
      {
        hostname: HOST,
        port,
        path: "/api/health",
        method,
        headers,
      },
      (res) => {
        let size = 0;
        let raw = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          if (settled) return;
          size += Buffer.byteLength(chunk, "utf8");
          if (size > HEALTH_RESPONSE_LIMIT) {
            finish(new Error("health response exceeded its size limit"));
            res.destroy();
            return;
          }
          raw += chunk;
        });
        res.on("end", () => {
          if (settled) return;
          const statusCode = res.statusCode || 0;
          if (statusCode < 200 || statusCode >= 300) {
            finish(null, { statusCode, value: null });
            return;
          }
          try {
            finish(null, { statusCode, value: raw.length > 0 ? JSON.parse(raw) : null });
          } catch {
            finish(new Error("health endpoint returned invalid JSON"));
          }
        });
        res.on("error", (err) => finish(err));
      }
    );
    req.on("error", (err) => finish(err));
    req.setTimeout(timeoutMs, () => req.destroy(new Error("health request timed out")));
    req.end(body === null ? undefined : body);
  });
}

function waitForServer(port, timeoutMs, childProc) {
  const url = loopbackOrigin(port);
  return new Promise((resolve, reject) => {
    let settled = false;
    const deadline = Date.now() + timeoutMs;

    const cleanup = () => {
      if (childProc) {
        childProc.removeListener("exit", onChildExit);
        childProc.removeListener("error", onChildError);
      }
    };
    const fail = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };
    const onChildExit = (code, signal) => {
      fail(new Error(`Next server exited prematurely (code=${code}, signal=${signal})`));
    };
    const onChildError = (err) => fail(new Error(`Next server spawn error: ${err.message}`));

    if (childProc) {
      if (childProc.exitCode !== null || childProc.signalCode !== null) {
        fail(new Error("Next server exited before its health check"));
        return;
      }
      childProc.once("exit", onChildExit);
      childProc.once("error", onChildError);
    }

    const tryOnce = async () => {
      if (settled) return;
      try {
        const { statusCode, value } = await requestHealth(port);
        if (statusCode !== 200 || !isExpectedHealthIdentity(value)) {
          throw new Error("response was not the authenticated EDMS health identity");
        }
        if (settled) return;
        settled = true;
        cleanup();
        resolve(url);
        return;
      } catch (err) {
        if (settled) return;
        if (Date.now() >= deadline) {
          fail(new Error("Next server did not provide the expected authenticated health identity in time"));
        } else {
          setTimeout(tryOnce, 400);
        }
      }
    };
    void tryOnce();
  });
}

async function postHealthAction(port, action, timeoutMs = 2500) {
  const { statusCode, value } = await requestHealth(port, { method: "POST", action, timeoutMs });
  if (statusCode < 200 || statusCode >= 300 || !value || value.ok !== true) {
    throw new Error(`health ${action} action failed (HTTP ${statusCode})`);
  }
  return value;
}

// ---------------------------------------------------------------------------
// Standalone Next server boot.
// ---------------------------------------------------------------------------
function nextServerDir() {
  return IS_DEV ? null : path.join(process.resourcesPath, "standalone");
}

async function bootNext(port) {
  const dirs = userDataDir();
  const defaultDataDir = IS_DEV ? path.join(process.cwd(), "data") : dirs.data;
  const dbFile = resolveDatabaseFilePath(
    process.env.DATABASE_URL,
    process.env.EDMS_DATA_DIR || defaultDataDir
  );
  const activeDataDir = path.dirname(dbFile);
  const restoreOverrides = {
    dbFile,
    storageDir: path.resolve(process.env.EDMS_STORAGE_DIR || (IS_DEV ? path.join(process.cwd(), "storage") : dirs.storage)),
    scriptsDir: path.resolve(process.env.EDMS_SCRIPTS_DIR || (IS_DEV ? path.join(process.cwd(), "scripts") : dirs.scripts)),
    configFile: IS_DEV ? path.join(process.cwd(), ".env") : null,
  };
  fs.mkdirSync(activeDataDir, { recursive: true });
  fs.mkdirSync(restoreOverrides.storageDir, { recursive: true });
  fs.mkdirSync(restoreOverrides.scriptsDir, { recursive: true });

  // A pending restore is fatal on failure; never open Next over unknown state.
  pendingRestoreCompletion = null;
  pendingRestoreCompletion = applyPendingRestore(activeDataDir, restoreOverrides);

  if (IS_DEV) {
    // The separately launched dev server normally has EDMS_LOOPBACK_TOKEN
    // unset. To enforce the proxy in development, export one explicit shared
    // value to both dev processes; packaged startup always generates its own.
    const devPort = Number(process.env.EDMS_DEV_PORT || "3000");
    if (!Number.isInteger(devPort) || devPort < 1 || devPort > 65535) {
      throw new Error("invalid EDMS_DEV_PORT");
    }
    activePort = devPort;
    await waitForServer(devPort, 20_000, null);
    completePendingRestoreAfterOpen(pendingRestoreCompletion);
    pendingRestoreCompletion = null;
    return loopbackOrigin(devPort);
  }

  activePort = port;
  const sdir = nextServerDir();
  const serverJs = path.join(sdir, "server.js");
  logStartup(`boot: dataDir=${activeDataDir} userDataBase=${baseUserData()}`);
  logStartup(`boot: standalone=${serverJs} exists=${fs.existsSync(serverJs)}`);
  if (!fs.existsSync(serverJs)) throw new Error(`standalone server.js not found at ${serverJs}`);

  const env = { ...process.env };
  env.ELECTRON_RUN_AS_NODE = "1";
  env.HOSTNAME = HOST;
  env.PORT = String(port);
  env.EDMS_DATA_DIR = activeDataDir;
  env.EDMS_STORAGE_DIR = restoreOverrides.storageDir;
  env.EDMS_SCRIPTS_DIR = restoreOverrides.scriptsDir;
  // Canonicalize the exact live path used by the restore hook, including a
  // custom basename supplied through DATABASE_URL.
  env.DATABASE_URL = pathToFileURL(dbFile).href;
  activeAuthSecret = ensureAuthSecret();
  env.AUTH_SECRET = activeAuthSecret;
  env.EDMS_LOOPBACK_TOKEN = LOOPBACK_TOKEN;

  // Bundled Tesseract: the child runs with ELECTRON_RUN_AS_NODE, so resources
  // must be passed explicitly rather than resolved through process.resourcesPath.
  try {
    const bundledExe = path.join(process.resourcesPath, "tesseract", "tesseract.exe");
    const bundledData = path.join(process.resourcesPath, "tesseract", "tessdata");
    if (fs.existsSync(bundledExe) && fs.existsSync(bundledData)) {
      env.TESSERACT_SRC = bundledExe;
      env.TESSDATA_PREFIX = bundledData;
    }
  } catch { /* OCR falls back to PATH/machine install */ }

  if (fs.existsSync(path.join(process.resourcesPath, "scan-wia.ps1"))) {
    fs.copyFileSync(
      path.join(process.resourcesPath, "scan-wia.ps1"),
      path.join(restoreOverrides.scriptsDir, "scan-wia.ps1")
    );
  }

  logStartup(`boot: spawning Next server on port ${port} (cwd=${sdir})`);
  serverProcess = spawn(process.execPath, [serverJs], {
    cwd: sdir,
    env,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  const stdoutLog = createRedactedLogStream((text) => process.stdout.write(`[next] ${text}`));
  const stderrLog = createRedactedLogStream((text) => {
    process.stderr.write(`[next-err] ${text}`);
    logStartup(`[next-err] ${text.trimEnd()}`);
  });
  serverProcess.stdout.on("data", stdoutLog.push);
  serverProcess.stderr.on("data", stderrLog.push);
  serverProcess.once("close", () => {
    stdoutLog.flush();
    stderrLog.flush();
  });
  serverProcess.on("error", (err) => logStartup(`[next] spawn error: ${err.message}`));
  serverProcess.on("exit", (code, signal) => {
    logStartup(`[next] server exited code=${code} signal=${signal}`);
    if (code !== 0) console.error(`[next] exited with code ${code}`);
  });

  try {
    const url = await waitForServer(port, 45_000, serverProcess);
    // Health is the post-open verification boundary. Rollback copies and the
    // journal survive until this succeeds and resumable cleanup finishes.
    completePendingRestoreAfterOpen(pendingRestoreCompletion);
    pendingRestoreCompletion = null;
    logStartup(`boot: authenticated EDMS server is ready on port ${port}`);
    return url;
  } catch (err) {
    logStartup(`boot: FAILED — ${err.message}`);
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Child termination: killed means a signal was sent, not that the process
// exited. Every boot-failure and quit path waits for exit with a bounded force
// fallback before showing recovery guidance or completing application exit.
// ---------------------------------------------------------------------------
function childHasExited(child) {
  return !child || child.exitCode !== null || child.signalCode !== null;
}

function waitForChildExit(child, timeoutMs) {
  if (childHasExited(child)) return Promise.resolve(true);
  return new Promise((resolve) => {
    let timer = null;
    const done = (exited) => {
      if (timer) clearTimeout(timer);
      child.removeListener("exit", onExit);
      resolve(exited);
    };
    const onExit = () => done(true);
    child.once("exit", onExit);
    timer = setTimeout(() => done(false), timeoutMs);
  });
}

async function stopNextChild() {
  const child = serverProcess;
  if (childHasExited(child)) return true;
  try { child.kill(); } catch { /* bounded wait below remains authoritative */ }
  if (await waitForChildExit(child, CHILD_STOP_TIMEOUT_MS)) return true;

  logStartup("shutdown: Next did not exit after termination request; forcing stop");
  try { child.kill("SIGKILL"); } catch { /* bounded fallback below */ }
  const exited = await waitForChildExit(child, CHILD_KILL_TIMEOUT_MS);
  if (!exited) logStartup("shutdown: Next still had not exited after the bounded fallback");
  return exited;
}

// ---------------------------------------------------------------------------
// Window and navigation lockdown.
// ---------------------------------------------------------------------------
function openApprovedExternal(url) {
  if (!isApprovedExternalUrl(url, process.env.NEXT_PUBLIC_DONATE_URL)) return;
  void shell.openExternal(url).catch(() => {});
}

function installLoopbackHeaderInjection(targetWindow, port) {
  const expectedWebContentsId = targetWindow.webContents.id;
  const session = targetWindow.webContents.session;
  const origin = loopbackOrigin(port);

  session.webRequest.onBeforeSendHeaders({ urls: [`${origin}/*`] }, (details, callback) => {
    const requestHeaders = { ...details.requestHeaders };
    for (const name of Object.keys(requestHeaders)) {
      if (name.toLowerCase() === LOOPBACK_TOKEN_HEADER) delete requestHeaders[name];
    }
    if (
      details.webContentsId === expectedWebContentsId &&
      isExactLoopbackUrl(details.url, port)
    ) {
      requestHeaders[LOOPBACK_TOKEN_HEADER] = LOOPBACK_TOKEN;
    }
    callback({ requestHeaders });
  });
}

async function createWindow(url) {
  if (!isExactLoopbackUrl(url, activePort)) throw new Error("refusing an untrusted initial window URL");
  win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 600,
    show: false,
    frame: false,
    backgroundColor: "#f2f5fa",
    icon: app.isPackaged
      ? path.join(process.resourcesPath, "icon", "icon-256.png")
      : path.join(__dirname, "..", "resources", "icon", "icon-256.png"),
    title: "أرشيف — نظام الأرشفة الإلكتروني",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      // A command-line switch can never disable the production sandbox. The
      // explicit development escape hatch is not representative of releases.
      sandbox: app.isPackaged ? true : !app.commandLine.hasSwitch("no-sandbox"),
      spellcheck: false,
    },
  });

  installLoopbackHeaderInjection(win, activePort);
  win.once("ready-to-show", () => win.show());

  // Local documents stay in this authenticated webContents. A target=_blank
  // document is loaded internally rather than handed to the OS browser or a
  // new, unauthorized webContents. Only the explicit HTTPS allowlist and the
  // developer's one literal mailto address can leave the app; arbitrary HTTP,
  // mailto, file/custom schemes and URL aliases are denied.
  win.webContents.setWindowOpenHandler(({ url: target }) => {
    if (isExactLoopbackUrl(target, activePort)) {
      void win.loadURL(target).catch((err) => logStartup(`window: internal load failed — ${err.message}`));
    } else {
      openApprovedExternal(target);
    }
    return { action: "deny" };
  });

  win.webContents.on("will-navigate", (event, target, _isInPlace, isMainFrame) => {
    if (isMainFrame === false) {
      event.preventDefault();
      return;
    }
    if (isExactLoopbackUrl(target, activePort)) return;
    event.preventDefault();
    openApprovedExternal(target);
  });

  // Electron's frame-level event covers subframes explicitly. Empty URLs and
  // every non-main-frame navigation fail closed, including same-origin frames.
  win.webContents.on("will-frame-navigate", (details) => {
    if (!details.isMainFrame || !isExactLoopbackUrl(details.url, activePort)) {
      details.preventDefault();
    }
  });

  win.webContents.on("will-redirect", (event, target, _isInPlace, isMainFrame) => {
    if (isMainFrame === false || !isExactLoopbackUrl(target, activePort)) event.preventDefault();
  });

  win.webContents.on("did-fail-load", (_e, errorCode, errorDescription, validatedURL, isMainFrame) => {
    logStartup(
      `render: did-fail-load code=${errorCode} (${errorDescription}) mainFrame=${isMainFrame} url=${validatedURL}`
    );
  });
  win.webContents.on("render-process-gone", (_e, details) => {
    logStartup(`render: process gone ${JSON.stringify(details)}`);
  });
  win.webContents.on("unresponsive", () => logStartup("render: unresponsive"));
  win.webContents.on("preload-error", (_e, preloadPath, err) => {
    logStartup(`render: preload-error ${preloadPath}: ${err && err.message}`);
  });
  const consoleDeadline = Date.now() + 60_000;
  win.webContents.on("console-message", (...args) => {
    if (Date.now() > consoleDeadline) return;
    const d = args[1];
    const level = d && typeof d === "object" ? d.level : args[1];
    const message = d && typeof d === "object" ? d.message : args[2];
    const where = d && typeof d === "object" ? `${d.sourceId}:${d.lineNumber}` : `${args[4]}:${args[3]}`;
    if (typeof level !== "number" || level < 2) return;
    logStartup(`render: console ${where} ${message}`);
  });

  const sendState = () => {
    if (win && !win.isDestroyed()) {
      win.webContents.send("window:state", {
        maximized: win.isMaximized(),
        fullscreen: win.isFullScreen(),
      });
    }
  };
  win.on("maximize", sendState);
  win.on("unmaximize", sendState);
  win.on("enter-full-screen", sendState);
  win.on("leave-full-screen", sendState);

  // Closing the desktop window clears the session cookie before reissuing close.
  let loggingOut = false;
  win.on("close", (e) => {
    if (loggingOut) return;
    e.preventDefault();
    loggingOut = true;
    (async () => {
      try {
        const ses = win.webContents.session;
        const all = await ses.cookies.get({});
        await Promise.all(
          all
            .filter((c) => c.name === SESSION_COOKIE)
            .map((c) => {
              const scheme = c.secure ? "https" : "http";
              const domain = (c.domain || "").replace(/^\./, "");
              return ses.cookies
                .remove(`${scheme}://${domain}${c.path || "/"}`, c.name)
                .catch(() => {});
            })
        );
      } catch {
        /* logout is best-effort — never trap the window */
      } finally {
        if (win && !win.isDestroyed()) win.close();
      }
    })();
  });

  const loadOnce = (target, ms) =>
    new Promise((resolve, reject) => {
      const done = (ok, why) => {
        clearTimeout(timer);
        win.webContents.removeListener("did-finish-load", onFinish);
        win.webContents.removeListener("did-fail-load", onFail);
        win.webContents.removeListener("render-process-gone", onGone);
        ok ? resolve() : reject(new Error(why));
      };
      const onFinish = () => {
        const loadedUrl = win.webContents.getURL();
        if (!isExactLoopbackUrl(loadedUrl, activePort)) {
          done(false, "refusing a loaded page outside the EDMS origin");
          return;
        }
        logStartup("window: authenticated EDMS page loaded");
        done(true);
      };
      const onFail = (_e, code, description, failedUrl, isMainFrame) => {
        if (!isMainFrame || code === -3) return; // superseded login redirect
        done(false, `page load failed ${code} (${description}) ${failedUrl}`);
      };
      const onGone = (_e, details) => {
        const how = (details && details.reason) || "gone";
        const code = details && details.exitCode;
        done(false, `renderer ${how}${code == null ? "" : ` (exit ${code})`}`);
      };
      const timer = setTimeout(() => done(false, `window did not finish loading in ${ms}ms`), ms);
      win.webContents.on("did-finish-load", onFinish);
      win.webContents.on("did-fail-load", onFail);
      win.webContents.on("render-process-gone", onGone);
      logStartup("window: loading the EDMS loopback origin");
      win.loadURL(target).catch((err) => {
        logStartup(`window: loadURL rejected — ${(err && err.message) || err}`);
      });
    });

  await loadOnce(url, 45_000);
  return win;
}

// ---------------------------------------------------------------------------
// Canonical remembered-username store. Kept in this staged entrypoint for the
// same packaging reason as the validators above.
// ---------------------------------------------------------------------------
const USERNAME_KEY = "username";
const MAX_USERNAME_UTF8_BYTES = 320;
const MAX_CIPHERTEXT_BYTES = 4096;
const MAX_STORE_FILE_BYTES = 16 * 1024;
const MAX_BASE64_LENGTH = 4 * Math.ceil(MAX_CIPHERTEXT_BYTES / 3);

function isValidUsername(value) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    Buffer.byteLength(value, "utf8") <= MAX_USERNAME_UTF8_BYTES &&
    !/[\u0000-\u001f\u007f]/.test(value)
  );
}

function decodeCiphertext(value) {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > MAX_BASE64_LENGTH ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)
  ) {
    throw new Error("invalid remembered-username ciphertext");
  }
  const decoded = Buffer.from(value, "base64");
  if (
    decoded.length === 0 ||
    decoded.length > MAX_CIPHERTEXT_BYTES ||
    decoded.toString("base64") !== value
  ) {
    throw new Error("invalid remembered-username ciphertext");
  }
  return decoded;
}

function hasUsername(store) {
  return Object.prototype.hasOwnProperty.call(store, USERNAME_KEY);
}

function sameStore(a, b) {
  return hasUsername(a) === hasUsername(b) && (!hasUsername(a) || a.username === b.username);
}

class SecureUsernameStore {
  constructor({ baseDir, safeStorage, fsImpl = fs, cryptoImpl = crypto }) {
    if (!baseDir || !safeStorage) throw new TypeError("secure store is not configured");
    this.baseDir = baseDir;
    this.safeStorage = safeStorage;
    this.fs = fsImpl;
    this.crypto = cryptoImpl;
    this.primaryFile = path.join(baseDir, "secure-store.json");
    this.legacyFile = path.join(baseDir, "secrets.json");
  }

  readStore(file) {
    let stat;
    try {
      stat = this.fs.lstatSync(file);
    } catch (err) {
      if (err && err.code === "ENOENT") {
        return { exists: false, store: Object.create(null), dirty: false };
      }
      throw err;
    }
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new Error("remembered-username store is not a regular file");
    }
    if (stat.size > MAX_STORE_FILE_BYTES) {
      throw new Error("remembered-username store exceeds its size limit");
    }
    const raw = this.fs.readFileSync(file, "utf8");
    if (Buffer.byteLength(raw, "utf8") > MAX_STORE_FILE_BYTES) {
      throw new Error("remembered-username store exceeds its size limit");
    }
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("remembered-username store has an invalid format");
    }

    const store = Object.create(null);
    let dirty = false;
    for (const [key, value] of Object.entries(parsed)) {
      if (key !== USERNAME_KEY) {
        // Legacy password ciphertext is discarded without decryption.
        dirty = true;
        continue;
      }
      try {
        decodeCiphertext(value);
        store.username = value;
      } catch {
        dirty = true;
      }
    }
    return { exists: true, store, dirty };
  }

  assertMissing(file) {
    try {
      this.fs.lstatSync(file);
    } catch (err) {
      if (err && err.code === "ENOENT") return;
      throw err;
    }
    throw new Error("legacy credential store could not be deleted");
  }

  writeVerified(store) {
    const clean = Object.create(null);
    if (hasUsername(store)) {
      decodeCiphertext(store.username);
      clean.username = store.username;
    }
    const serialized = JSON.stringify(clean);
    this.fs.mkdirSync(this.baseDir, { recursive: true, mode: 0o700 });
    const tempFile = `${this.primaryFile}.${process.pid}.${this.crypto
      .randomBytes(12)
      .toString("hex")}.tmp`;
    let fd = null;
    let renamed = false;
    let failure = null;
    try {
      fd = this.fs.openSync(tempFile, "wx", 0o600);
      this.fs.writeFileSync(fd, serialized, { encoding: "utf8" });
      this.fs.fsyncSync(fd);
      this.fs.closeSync(fd);
      fd = null;
      this.fs.renameSync(tempFile, this.primaryFile);
      renamed = true;
    } catch (err) {
      failure = err;
    }
    if (fd !== null) {
      try { this.fs.closeSync(fd); } catch (err) {
        failure = preserveCleanupFailure(failure, err, "could not close an incomplete credential-store write");
      }
    }
    if (!renamed) {
      try { this.fs.unlinkSync(tempFile); } catch (err) {
        if (!err || err.code !== "ENOENT") {
          failure = preserveCleanupFailure(failure, err, "could not clean up an incomplete credential-store write");
        }
      }
    }
    if (failure !== null) throw failure;

    const verified = this.readStore(this.primaryFile);
    if (!verified.exists || verified.dirty || !sameStore(verified.store, clean)) {
      throw new Error("remembered-username store verification failed");
    }
  }

  migrate() {
    const primary = this.readStore(this.primaryFile);
    const legacy = this.readStore(this.legacyFile);
    const merged = Object.assign(Object.create(null), primary.store);
    let dirty = primary.dirty;
    if (legacy.exists) {
      if (!hasUsername(merged) && hasUsername(legacy.store)) merged.username = legacy.store.username;
      // Verify canonical data (even an empty record) before legacy deletion.
      dirty = true;
    }
    if (dirty) this.writeVerified(merged);
    if (legacy.exists) {
      const verified = this.readStore(this.primaryFile);
      if (!verified.exists || verified.dirty || !sameStore(verified.store, merged)) {
        throw new Error("canonical credential migration was not verified");
      }
      try {
        this.fs.unlinkSync(this.legacyFile);
      } catch (err) {
        if (!err || err.code !== "ENOENT") throw err;
      }
      this.assertMissing(this.legacyFile);
    }
    return merged;
  }

  setUsername(value) {
    if (!isValidUsername(value)) throw new Error("invalid remembered username");
    if (!this.safeStorage.isEncryptionAvailable()) {
      throw new Error("OS credential encryption is unavailable");
    }
    this.migrate();
    const encrypted = this.safeStorage.encryptString(value);
    if (!Buffer.isBuffer(encrypted) || encrypted.length === 0 || encrypted.length > MAX_CIPHERTEXT_BYTES) {
      throw new Error("remembered-username ciphertext exceeds its size limit");
    }
    const store = Object.create(null);
    store.username = encrypted.toString("base64");
    this.writeVerified(store);
  }

  getUsername() {
    const store = this.migrate();
    if (!hasUsername(store)) return null;
    if (!this.safeStorage.isEncryptionAvailable()) {
      throw new Error("OS credential decryption is unavailable");
    }
    const value = this.safeStorage.decryptString(decodeCiphertext(store.username));
    if (!isValidUsername(value)) throw new Error("stored remembered username is invalid");
    return value;
  }

  deleteUsername() {
    const store = this.migrate();
    if (!hasUsername(store)) return;
    this.writeVerified(Object.create(null));
  }
}

// ---------------------------------------------------------------------------
// IPC — window controls plus the fixed remembered-username bridge.
// ---------------------------------------------------------------------------
function authorized(event) {
  return Boolean(win && !win.isDestroyed()) && isAuthorizedIpcEvent(event, win.webContents, activePort);
}

function registerIpc() {
  ipcMain.on("win:minimize", (event) => {
    if (!authorized(event)) return;
    win.minimize();
  });
  ipcMain.on("win:maximize-toggle", (event) => {
    if (!authorized(event)) return;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  });
  ipcMain.on("win:close", (event) => {
    if (!authorized(event)) return;
    win.close();
  });
  ipcMain.handle("win:is-maximized", (event) => {
    if (!authorized(event)) return false;
    return win.isMaximized();
  });
  ipcMain.handle("win:state", (event) => {
    if (!authorized(event)) return { maximized: false, fullscreen: false };
    return { maximized: win.isMaximized(), fullscreen: win.isFullScreen() };
  });

  const { safeStorage } = require("electron");
  const store = new SecureUsernameStore({ baseDir: baseUserData(), safeStorage });
  try {
    store.migrate();
  } catch (err) {
    // Remembered-username migration must not block application startup. Every
    // operation retries and accurately reports failure instead of diverging.
    logStartup(`credentials: migration failed — ${err.message}`);
  }

  ipcMain.handle("secure:username:set", (event, value) => {
    try {
      if (!authorized(event)) return false;
      store.setUsername(value);
      return true;
    } catch (err) {
      console.error("[main] secure username set failed:", redactSensitiveLog(err.message));
      return false;
    }
  });
  ipcMain.handle("secure:username:get", (event) => {
    try {
      if (!authorized(event)) return null;
      return store.getUsername();
    } catch (err) {
      console.error("[main] secure username get failed:", redactSensitiveLog(err.message));
      return null;
    }
  });
  ipcMain.handle("secure:username:delete", (event) => {
    try {
      if (!authorized(event)) return false;
      store.deleteUsername();
      return true;
    } catch (err) {
      // In particular, canonical rename and legacy unlink/verification errors
      // return false; deletion is never reported as successful on a best effort.
      console.error("[main] secure username delete failed:", redactSensitiveLog(err.message));
      return false;
    }
  });
}

// ---------------------------------------------------------------------------
// Lifecycle.
// ---------------------------------------------------------------------------
app.disableHardwareAcceleration();
app.commandLine.appendSwitch("disable-gpu");
app.commandLine.appendSwitch("disable-software-rasterizer");
app.commandLine.appendSwitch("disable-gpu-compositing");
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  logStartup("boot: single-instance lock DENIED — handing over and exiting");
  app.quit();
} else {
  if (!IS_DEV && isPortable()) {
    try { app.setPath("userData", path.join(portableBase(), "edms-data")); } catch { /* keep default */ }
  }
  app.on("second-instance", () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  app.whenReady().then(async () => {
    try {
      logStartup("boot: app ready — starting Next server");
      registerIpc();
      const url = await bootNext(await getFreePort());
      await createWindow(url);
      logStartup("boot: window created, app is up");
    } catch (err) {
      logStartup(`boot: FAILED — ${redactSensitiveLog((err && err.stack) || err)}`);
      console.error("[main] startup failed:", redactSensitiveLog((err && err.stack) || err));

      // Recovery copies run only while Next is stopped. Await the child before
      // presenting guidance after a health, verification or cleanup failure.
      await stopNextChild();
      if (err && (err.code === "EDMS_PENDING_RESTORE_FAILED" || err.code === "EDMS_RESTORE_ROLLBACK_FAILED")) {
        try {
          const { dialog } = require("electron");
          const rollbackFailed = err.code === "EDMS_RESTORE_ROLLBACK_FAILED";
          dialog.showErrorBox(
            rollbackFailed ? "فشل التراجع عن الاستعادة" : "تعذّرت الاستعادة المؤجلة",
            rollbackFailed
              ? "أُوقف الخادم ولن يُسمح ببدء التشغيل لأن الجيل السابق لم يُستعد بالكامل. احتفظ بملفات restore-pending.json وrestore-journal.json ومجلدي restore-staging وrestore-rollback دون تعديل، واستعد البيانات دون اتصال أو اطلب الدعم الفني. لا تبدأ عملية استعادة أخرى فوق هذه الآثار."
              : "أُوقف الخادم لحماية بياناتك. تتحقق عملية الاستعادة من الجيل الجديد بعد فتحه، وتستعيد الجيل السابق كاملاً عند انقطاع التطبيق قبل اكتمالها. إذا كانت الرسالة تؤكد اكتمال التراجع فأعد تشغيل EDMS؛ وإلا راجع restore-journal.json واحتفظ بجميع ملفات ومجلدات الاستعادة قبل طلب الدعم."
          );
        } catch { /* headless runner */ }
      }
      app.exit(1);
    }

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0 && win) win.show();
    });
  });

  // Notify-only updates. The backup button uses the authenticated health
  // maintenance action; it never copies a live DB/WAL directly in Electron.
  const RELEASES_URL = "https://github.com/zeiad6/Edms-archive/releases/latest";
  function notifyUpdateAvailable(info) {
    if (isQuitting || !win || win.isDestroyed()) return;
    const { dialog } = require("electron");
    const ver = (info && info.version) || "";
    dialog
      .showMessageBox(win, {
        type: "info",
        title: "تحديث متوفر",
        message: `يتوفر إصدار جديد من البرنامج${ver ? ` (${ver})` : ""}.`,
        detail: "يوصى بإنشاء لقطة متسقة لقاعدة البيانات قبل التحديث. لن يبدأ التنزيل تلقائياً.",
        buttons: ["إنشاء لقطة آمنة الآن ثم التحديث", "الانتقال إلى التحميل", "لاحقاً"],
        defaultId: 0,
        cancelId: 2,
      })
      .then(async (r) => {
        if (r.response === 0 && activePort && serverProcess && !childHasExited(serverProcess)) {
          try {
            await postHealthAction(activePort, "snapshot", 15_000);
            logStartup("updater: authenticated pre-update snapshot completed");
          } catch (err) {
            logStartup(`updater: snapshot failed — ${err.message}`);
            dialog.showErrorBox(
              "لم تكتمل اللقطة الاحتياطية",
              "لم يفتح النظام صفحة التحديث لأن اللقطة المتسقة لم تكتمل. أعد المحاولة بعد انتهاء أي نسخ أو استعادة أخرى، أو أنشئ نسخة احتياطية من إعدادات النظام قبل التحديث."
            );
            return;
          }
          openApprovedExternal(RELEASES_URL);
        } else if (r.response === 1) {
          openApprovedExternal(RELEASES_URL);
        } else if (r.response === 0) {
          dialog.showErrorBox("النسخ الاحتياطي غير متاح", "خادم النظام ليس متاحاً لإنشاء لقطة آمنة الآن.");
        }
      })
      .catch(() => {});
  }
  app.whenReady().then(() => {
    if (!app.isPackaged) return;
    try {
      const { autoUpdater } = require("electron-updater");
      autoUpdater.autoDownload = false;
      autoUpdater.autoInstallOnAppQuit = false;
      let notifiedFor = null;
      autoUpdater.on("update-available", (info) => {
        const ver = (info && info.version) || "latest";
        if (notifiedFor === ver) return;
        notifiedFor = ver;
        console.log(`[updater] update available: ${ver}`);
        notifyUpdateAvailable(info);
      });
      autoUpdater.on("update-not-available", () => console.log("[updater] up to date"));
      autoUpdater.on("error", (e) => {
        console.log(`[updater] check failed (quiet): ${redactSensitiveLog(e && e.message)}`);
      });
      const check = () => {
        if (isQuitting) return;
        autoUpdater.checkForUpdates().catch(() => {});
      };
      setTimeout(check, 20_000);
      setInterval(check, 6 * 60 * 60 * 1000);
      console.log("[updater] GitHub update checks enabled");
    } catch (e) {
      console.error("[updater] init failed:", redactSensitiveLog(e.message));
    }
  });

  app.on("window-all-closed", () => app.quit());

  let quitInProgress = false;
  let quitReady = false;
  app.on("before-quit", (e) => {
    if (quitReady) return;
    if (quitInProgress) {
      e.preventDefault();
      return;
    }
    if (!activePort || childHasExited(serverProcess)) {
      quitReady = true;
      return;
    }

    e.preventDefault();
    quitInProgress = true;
    isQuitting = true; // suppress updater work and any further update prompts
    try {
      if (win && !win.isDestroyed()) win.webContents.stop();
    } catch { /* renderer may already be gone */ }

    void (async () => {
      try {
        await postHealthAction(activePort, "checkpoint", 2500);
        logStartup("shutdown: authenticated WAL checkpoint completed");
      } catch (err) {
        // A checkpoint failure is never reported as success. Shutdown still
        // proceeds only through the bounded child-exit path below.
        logStartup(`shutdown: WAL checkpoint failed — ${err.message}`);
      }
      await stopNextChild();
      quitReady = true;
      app.quit();
    })();
  });
}
