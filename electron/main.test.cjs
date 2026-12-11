"use strict";

// Unit fixtures for the staged main entrypoint. Electron is mocked before the
// source is evaluated, so these tests exercise the shipped validators/store
// without starting an app, server, window, build or package manager.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { pathToFileURL } = require("url");
const vm = require("vm");

function loadMain(t, { packaged = true } = {}) {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), "edms-electron-unit-"));
  t.after(() => fs.rmSync(userData, { recursive: true, force: true }));
  const app = {
    isPackaged: packaged,
    commandLine: { appendSwitch() {}, hasSwitch: () => false },
    disableHardwareAcceleration() {},
    requestSingleInstanceLock: () => true,
    setPath() {},
    getPath: (name) => name === "exe" ? path.join(userData, "edms.exe") : userData,
    whenReady: () => ({ then() {} }),
    on() {},
    quit() {},
    exit() {},
    getVersion: () => "0.0.0-test",
  };
  const electron = {
    app,
    BrowserWindow: function BrowserWindow() {},
    ipcMain: { on() {}, handle() {} },
    shell: { openExternal: async () => {} },
    safeStorage: {},
  };
  const context = vm.createContext({
    __dirname: path.join(__dirname),
    Buffer,
    URL,
    clearTimeout,
    console: { log() {}, error() {}, warn() {} },
    exports: {},
    module: { exports: {} },
    process,
    require: (id) => id === "electron" ? electron : require(id),
    setInterval,
    setTimeout,
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, "main.cjs"), "utf8"), context, {
    filename: "main.cjs",
  });
  return { context, userData };
}

function evaluate(context, expression) {
  return vm.runInContext(expression, context);
}

let restoreSequence = 0;

function restoreFixture(userData, { parts = ["database"], dbBasename = "edms.db" } = {}) {
  const dataDir = path.join(userData, "data");
  const storageDir = path.join(userData, "storage");
  const scriptsDir = path.join(userData, "scripts");
  const operationId = `test-restore-${++restoreSequence}`;
  const stagingDir = path.join(dataDir, "restore-staging", operationId);
  const pendingDb = parts.includes("database") ? path.join(stagingDir, "database", "edms.db") : null;
  const configPath = parts.includes("config") ? path.join(stagingDir, "config", "env") : null;
  const dbFile = path.join(dataDir, dbBasename);
  const manifest = {
    formatVersion: 1,
    operationId,
    createdAt: new Date().toISOString(),
    parts: [...parts],
    stagingDir,
    pendingDb,
    configPath,
  };
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(stagingDir, { recursive: true });
  for (const part of parts) fs.mkdirSync(path.join(stagingDir, part), { recursive: true });
  const fixture = {
    dataDir,
    storageDir,
    scriptsDir,
    dbFile,
    manifest,
    stagingDir,
    overrides: {
      dbFile,
      storageDir,
      scriptsDir,
      configFile: path.join(userData, ".env"),
    },
  };
  writeRestoreManifest(fixture);
  return fixture;
}

function writeRestoreManifest(fixture) {
  fs.writeFileSync(
    path.join(fixture.dataDir, "restore-pending.json"),
    `${JSON.stringify(fixture.manifest, null, 2)}\n`
  );
}

function applyRestore(context, fixture) {
  return evaluate(context, "applyPendingRestore")(fixture.dataDir, fixture.overrides);
}

function completeRestore(context, completion) {
  evaluate(context, "completePendingRestoreAfterOpen")(completion);
}

function restoreArtifacts(dataDir) {
  return {
    manifest: path.join(dataDir, "restore-pending.json"),
    journal: path.join(dataDir, "restore-journal.json"),
    staging: path.join(dataDir, "restore-staging"),
    rollback: path.join(dataDir, "restore-rollback"),
  };
}

test("loopback, main-frame IPC and exact health identity fail closed", (t) => {
  const { context } = loadMain(t);
  const exact = evaluate(context, "isExactLoopbackUrl");
  assert.equal(exact("http://127.0.0.1:43110/login", 43110), true);
  assert.equal(exact("http://localhost:43110/", 43110), false);
  assert.equal(exact("https://127.0.0.1:43110/", 43110), false);
  assert.equal(exact("http://user@127.0.0.1:43110/", 43110), false);
  assert.equal(exact("http://127.0.0.1:43111/", 43110), false);

  const authorized = evaluate(context, "isAuthorizedIpcEvent");
  const mainFrame = { url: "http://127.0.0.1:43110/" };
  const contents = { mainFrame };
  assert.equal(authorized({ sender: contents, senderFrame: mainFrame }, contents, 43110), true);
  assert.equal(authorized({ sender: contents, senderFrame: { url: "" } }, contents, 43110), false);
  assert.equal(authorized({ sender: contents, senderFrame: { url: mainFrame.url } }, contents, 43110), false);

  const health = evaluate(context, "isExpectedHealthIdentity");
  assert.equal(health({ ok: true, service: "edms-archive" }), true);
  assert.equal(health({ ok: true, service: "edms-archive", extra: true }), false);
  assert.equal(health({ ok: true }), false);
});

test("external navigation allows only approved HTTPS destinations and one literal developer mailto", (t) => {
  const { context } = loadMain(t);
  const approved = evaluate(context, "isApprovedExternalUrl");
  const donate = "https://pay.example/checkout?campaign=edms";
  assert.equal(approved("https://github.com/zeiad6/Edms-archive", donate), true);
  assert.equal(approved("https://zeidexlink.zeidexsoft.com/zeidex", donate), true);
  assert.equal(approved("https://youtube.com/@idea-784-w7d", donate), true);
  assert.equal(approved("https://www.youtube.com/@idea-784-w7d", donate), true);
  assert.equal(approved("https://youtu.be/dQw4w9WgXcQ", donate), true);
  assert.equal(approved("https://www.tiktok.com/@ghost.7784", donate), true);
  assert.equal(approved("https://tiktok.com/@ghost.7784", donate), true);
  assert.equal(approved("mailto:z30432981@gmail.com", donate), true);
  assert.equal(approved(donate, donate), true);
  assert.equal(approved("https://pay.example/checkout?campaign=other", donate), false);
  assert.equal(approved("http://github.com/zeiad6/Edms-archive", donate), false);
  assert.equal(approved("https://youtube.com.evil.example/@idea-784-w7d", donate), false);
  assert.equal(approved("https://youtu.be.evil.example/dQw4w9WgXcQ", donate), false);
  assert.equal(approved("https://www.tiktok.com@evil.example/@ghost.7784", donate), false);
  assert.equal(approved("https://user@youtube.com/@idea-784-w7d", donate), false);
  assert.equal(approved("mailto:z30432981@gmail.com.evil", donate), false);
  assert.equal(approved("mailto:z30432981@gmail.com?subject=other", donate), false);
  assert.equal(approved("mailto:invalid@example.invalid", donate), false);
  assert.equal(approved("edms://youtube.com", donate), false);
  assert.equal(approved("https://github.com.example.invalid/", donate), false);
});

test("secure migration drops legacy password ciphertext and preserves only username", (t) => {
  const { context, userData } = loadMain(t);
  const Store = evaluate(context, "SecureUsernameStore");
  const decrypted = [];
  const safeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: (value) => Buffer.from(`test-cipher:${value}`),
    decryptString: (blob) => {
      const value = blob.toString();
      decrypted.push(value);
      return value.replace(/^test-cipher:/, "");
    },
  };
  const cipher = (value) => Buffer.from(`test-cipher:${value}`).toString("base64");
  fs.writeFileSync(
    path.join(userData, "secure-store.json"),
    JSON.stringify({ username: cipher("legacy-user"), password: cipher("legacy-password-material") })
  );
  fs.writeFileSync(path.join(userData, "secrets.json"), JSON.stringify({ password: cipher("old-material") }));

  const store = new Store({ baseDir: userData, safeStorage });
  assert.equal(store.getUsername(), "legacy-user");
  assert.deepEqual(decrypted, ["test-cipher:legacy-user"]);
  assert.equal(fs.existsSync(path.join(userData, "secrets.json")), false);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(userData, "secure-store.json"), "utf8"))), ["username"]);
});

test("secure deletion propagates legacy unlink failure", (t) => {
  const { context, userData } = loadMain(t);
  const Store = evaluate(context, "SecureUsernameStore");
  const legacy = path.join(userData, "secrets.json");
  fs.writeFileSync(legacy, JSON.stringify({ username: Buffer.from("test-cipher:user").toString("base64") }));
  const failingFs = Object.assign(Object.create(null), fs, {
    unlinkSync(file) {
      if (file === legacy) {
        const err = new Error("simulated legacy deletion failure");
        err.code = "EACCES";
        throw err;
      }
      return fs.unlinkSync(file);
    },
  });
  const store = new Store({
    baseDir: userData,
    safeStorage: { isEncryptionAvailable: () => true },
    fsImpl: failingFs,
  });
  assert.throws(() => store.deleteUsername(), /legacy deletion failure/);
  assert.equal(fs.existsSync(legacy), true);
});

test("manifest shape is exact and file URLs retain a custom database basename", (t) => {
  const { context, userData } = loadMain(t);
  const resolve = evaluate(context, "resolveDatabaseFilePath");
  const custom = path.join(userData, "custom-data", "archive-custom.db");
  assert.equal(resolve(pathToFileURL(custom).href, path.join(userData, "fallback")), custom);
  assert.equal(resolve(null, path.dirname(custom)), path.join(path.dirname(custom), "edms.db"));

  const fixture = restoreFixture(userData);
  fixture.manifest.unexpected = true;
  writeRestoreManifest(fixture);
  assert.throws(() => applyRestore(context, fixture), /manifest shape/);
  assert.equal(fs.existsSync(path.join(fixture.dataDir, "restore-journal.json")), false);
});

test("formatVersion 1 applies a staged DB and same-generation WAL to a custom live basename", (t) => {
  const { context, userData } = loadMain(t);
  const fixture = restoreFixture(userData, { dbBasename: "enterprise-custom.db" });
  fs.writeFileSync(fixture.dbFile, "old-database");
  fs.writeFileSync(`${fixture.dbFile}-wal`, "old-wal");
  fs.writeFileSync(`${fixture.dbFile}-shm`, "old-transient-shm");
  fs.writeFileSync(fixture.manifest.pendingDb, "new-database");
  fs.writeFileSync(`${fixture.manifest.pendingDb}-wal`, "new-wal");
  fs.writeFileSync(`${fixture.manifest.pendingDb}-shm`, "staged-transient-shm");

  const completion = applyRestore(context, fixture);
  assert.equal(completion.operationId, fixture.manifest.operationId);
  assert.equal(fs.readFileSync(fixture.dbFile, "utf8"), "new-database");
  assert.equal(fs.readFileSync(`${fixture.dbFile}-wal`, "utf8"), "new-wal");
  assert.equal(fs.existsSync(`${fixture.dbFile}-shm`), false);
  const artifacts = restoreArtifacts(fixture.dataDir);
  assert.equal(fs.existsSync(artifacts.manifest), true);
  assert.equal(fs.existsSync(artifacts.journal), true);
  assert.equal(fs.existsSync(artifacts.rollback), true);
  assert.equal(
    fs.readFileSync(path.join(artifacts.rollback, fixture.manifest.operationId, "database", "current.db"), "utf8"),
    "old-database"
  );

  completeRestore(context, completion);
  for (const artifact of Object.values(artifacts)) assert.equal(fs.existsSync(artifact), false);
});

test("storage and scripts are applied as complete staged generations", (t) => {
  const { context, userData } = loadMain(t);
  const fixture = restoreFixture(userData, { parts: ["storage", "scripts"] });
  fs.mkdirSync(path.join(fixture.storageDir, "old-nested"), { recursive: true });
  fs.writeFileSync(path.join(fixture.storageDir, "old-nested", "obsolete.txt"), "obsolete");
  fs.mkdirSync(fixture.scriptsDir, { recursive: true });
  fs.writeFileSync(path.join(fixture.scriptsDir, "obsolete.ps1"), "old-script");
  fs.mkdirSync(path.join(fixture.stagingDir, "storage", "nested"), { recursive: true });
  fs.writeFileSync(path.join(fixture.stagingDir, "storage", "nested", "document.txt"), "new-document");
  fs.writeFileSync(path.join(fixture.stagingDir, "scripts", "scan.ps1"), "new-script");

  const completion = applyRestore(context, fixture);
  assert.equal(fs.readFileSync(path.join(fixture.storageDir, "nested", "document.txt"), "utf8"), "new-document");
  assert.equal(fs.readFileSync(path.join(fixture.scriptsDir, "scan.ps1"), "utf8"), "new-script");
  assert.equal(fs.existsSync(path.join(fixture.storageDir, "old-nested")), false);
  assert.equal(fs.existsSync(path.join(fixture.scriptsDir, "obsolete.ps1")), false);
  completeRestore(context, completion);
  const artifacts = restoreArtifacts(fixture.dataDir);
  for (const artifact of Object.values(artifacts)) assert.equal(fs.existsSync(artifact), false);
  assert.deepEqual(fs.readdirSync(userData).filter((name) => name.includes(".restore-")), []);
});

test("outside-victim configPath is rejected before copy or deletion in packaged and development modes", (t) => {
  for (const packaged of [true, false]) {
    const { context, userData } = loadMain(t, { packaged });
    const fixture = restoreFixture(userData, { parts: ["config"] });
    const victim = path.join(userData, "outside-victim.env");
    fs.writeFileSync(victim, packaged ? "PACKAGED_FIXTURE=1\n" : "DEVELOPMENT_FIXTURE=1\n");
    fs.writeFileSync(fixture.manifest.configPath, "STAGED_FIXTURE=1\n");
    fixture.manifest.configPath = victim;
    writeRestoreManifest(fixture);
    assert.throws(() => applyRestore(context, fixture), /configPath does not match/);
    assert.equal(
      fs.readFileSync(victim, "utf8"),
      packaged ? "PACKAGED_FIXTURE=1\n" : "DEVELOPMENT_FIXTURE=1\n"
    );
    assert.equal(fs.existsSync(path.join(fixture.dataDir, "restore-journal.json")), false);
    assert.equal(fs.existsSync(path.join(fixture.dataDir, "restore-pending.json")), true);
  }
});

test("an incomplete applied journal rolls back and verifies the complete old generation", (t) => {
  const { context, userData } = loadMain(t);
  const fixture = restoreFixture(userData, { parts: ["database", "storage"] });
  fs.writeFileSync(fixture.dbFile, "old-database");
  fs.writeFileSync(`${fixture.dbFile}-wal`, "old-wal");
  fs.mkdirSync(fixture.storageDir, { recursive: true });
  fs.writeFileSync(path.join(fixture.storageDir, "old.txt"), "old-storage");
  fs.writeFileSync(fixture.manifest.pendingDb, "new-database");
  fs.writeFileSync(`${fixture.manifest.pendingDb}-wal`, "new-wal");
  fs.writeFileSync(path.join(fixture.stagingDir, "storage", "new.txt"), "new-storage");
  applyRestore(context, fixture); // no post-open completion: simulate interruption

  assert.throws(
    () => applyRestore(context, fixture),
    (err) => err.code === "EDMS_PENDING_RESTORE_FAILED" && /previous generation was restored/.test(err.message)
  );
  assert.equal(fs.readFileSync(fixture.dbFile, "utf8"), "old-database");
  assert.equal(fs.readFileSync(`${fixture.dbFile}-wal`, "utf8"), "old-wal");
  assert.deepEqual(fs.readdirSync(fixture.storageDir), ["old.txt"]);
  assert.equal(fs.readFileSync(path.join(fixture.storageDir, "old.txt"), "utf8"), "old-storage");
  const artifacts = restoreArtifacts(fixture.dataDir);
  for (const artifact of Object.values(artifacts)) assert.equal(fs.existsSync(artifact), false);
  assert.equal(applyRestore(context, fixture), null); // cleaned recovery does not block boot
});

test("rollback failure fails closed and preserves every recovery artifact", (t) => {
  const { context, userData } = loadMain(t);
  const fixture = restoreFixture(userData);
  fs.writeFileSync(fixture.dbFile, "old-database");
  fs.writeFileSync(fixture.manifest.pendingDb, "new-database");
  applyRestore(context, fixture);
  const artifacts = restoreArtifacts(fixture.dataDir);
  fs.unlinkSync(path.join(artifacts.rollback, fixture.manifest.operationId, "database", "current.db"));

  assert.throws(
    () => applyRestore(context, fixture),
    (err) => err.code === "EDMS_RESTORE_ROLLBACK_FAILED" && /Preserve restore-pending/.test(err.message)
  );
  for (const artifact of Object.values(artifacts)) assert.equal(fs.existsSync(artifact), true);
  const journal = JSON.parse(fs.readFileSync(artifacts.journal, "utf8"));
  assert.equal(journal.state, "rollback-failed");
});

test("a staged symlink is rejected without following it or touching live data", (t) => {
  if (process.platform === "win32") {
    t.skip("Unix symlink fixture; Windows junction/ACL coverage belongs in the Windows runner");
    return;
  }
  const { context, userData } = loadMain(t);
  const fixture = restoreFixture(userData);
  const outside = path.join(userData, "outside-database.db");
  fs.writeFileSync(outside, "outside-must-not-be-read-as-staged");
  fs.writeFileSync(fixture.dbFile, "old-database");
  fs.symlinkSync(outside, fixture.manifest.pendingDb);
  assert.throws(() => applyRestore(context, fixture), /symlink/);
  assert.equal(fs.readFileSync(fixture.dbFile, "utf8"), "old-database");
  assert.equal(fs.readFileSync(outside, "utf8"), "outside-must-not-be-read-as-staged");
  assert.equal(fs.existsSync(path.join(fixture.dataDir, "restore-journal.json")), false);
});

test("a missing staged database fails before live mutation or journal creation", (t) => {
  const { context, userData } = loadMain(t);
  const fixture = restoreFixture(userData);
  fs.writeFileSync(fixture.dbFile, "old-database");
  fs.writeFileSync(`${fixture.dbFile}-wal`, "old-wal");
  assert.throws(() => applyRestore(context, fixture), /Pending restore could not be applied/);
  assert.equal(fs.readFileSync(fixture.dbFile, "utf8"), "old-database");
  assert.equal(fs.readFileSync(`${fixture.dbFile}-wal`, "utf8"), "old-wal");
  assert.equal(fs.existsSync(path.join(fixture.dataDir, "restore-journal.json")), false);
  assert.equal(fs.existsSync(path.join(fixture.dataDir, "restore-pending.json")), true);
});

test("successful cleanup permits a subsequent restore generation", (t) => {
  const { context, userData } = loadMain(t);
  for (const value of ["first-generation", "second-generation"]) {
    const fixture = restoreFixture(userData);
    fs.writeFileSync(fixture.manifest.pendingDb, value);
    const completion = applyRestore(context, fixture);
    completeRestore(context, completion);
    assert.equal(fs.readFileSync(fixture.dbFile, "utf8"), value);
    const artifacts = restoreArtifacts(fixture.dataDir);
    for (const artifact of Object.values(artifacts)) assert.equal(fs.existsSync(artifact), false);
  }
});

test("ordinary AUTH_SECRET upgrade keeps the prior effective value and file bytes", (t) => {
  const { context, userData } = loadMain(t, { packaged: true });
  const file = path.join(userData, "auth_secret");
  fs.writeFileSync(file, "ordinary-upgrade-secret\n");
  const ensure = evaluate(context, "ensureAuthSecret");
  assert.equal(ensure(), "ordinary-upgrade-secret");
  assert.equal(ensure(), "ordinary-upgrade-secret");
  assert.equal(fs.readFileSync(file, "utf8"), "ordinary-upgrade-secret\n");
});

test("AUTH_SECRET cleanup failure preserves the primary persistence error", (t) => {
  const { context, userData } = loadMain(t, { packaged: true });
  const primary = new Error("primary rename failure");
  const cleanup = new Error("secondary unlink failure");
  const originalRename = fs.renameSync;
  const originalUnlink = fs.unlinkSync;
  fs.renameSync = () => { throw primary; };
  fs.unlinkSync = () => { throw cleanup; };
  try {
    const persist = evaluate(context, "persistAuthSecret");
    assert.throws(
      () => persist(path.join(userData, "auth_secret"), "test-only-candidate"),
      (error) => {
        assert.equal(error, primary);
        assert.equal(error.cleanupError, cleanup);
        return true;
      }
    );
  } finally {
    fs.renameSync = originalRename;
    fs.unlinkSync = originalUnlink;
  }
});

test("startup log redaction removes the effective child secret and credential fields", (t) => {
  const { context } = loadMain(t, { packaged: true });
  const previousSecret = process.env.AUTH_SECRET;
  process.env.AUTH_SECRET = "inherited-but-not-the-effective-secret";
  const effectiveSecret = "persisted-effective-child-secret-123456789";
  evaluate(context, `activeAuthSecret = ${JSON.stringify(effectiveSecret)}`);
  try {
    const redact = evaluate(context, "redactSensitiveLog");
    const loopbackToken = evaluate(context, "LOOPBACK_TOKEN");
    const credentialUrl = new URL("https://example.invalid");
    credentialUrl.username = "user";
    credentialUrl.password = "password";
    const credentialUrlString = credentialUrl.toString();
    const output = redact(
      `AUTH_SECRET=${effectiveSecret} inherited=${process.env.AUTH_SECRET} SESSION=session-value ` +
      `Authorization: Bearer bearer-value ${credentialUrlString} ${loopbackToken}`
    );
    assert.equal(output.includes(effectiveSecret), false);
    assert.equal(output.includes(process.env.AUTH_SECRET), false);
    assert.equal(output.includes("session-value"), false);
    assert.equal(output.includes("bearer-value"), false);
    assert.equal(output.includes("user:password"), false);
    assert.equal(output.includes(loopbackToken), false);
  } finally {
    if (previousSecret === undefined) delete process.env.AUTH_SECRET;
    else process.env.AUTH_SECRET = previousSecret;
  }
});

test("streaming redaction reconstructs chunks before emitting secrets", (t) => {
  const { context } = loadMain(t, { packaged: true });
  const effectiveSecret = "persisted-stream-secret-123456789";
  evaluate(context, `activeAuthSecret = ${JSON.stringify(effectiveSecret)}`);
  const writes = [];
  const createStream = evaluate(context, "createRedactedLogStream");
  const stream = createStream((text) => writes.push(text));
  stream.push("Authorization: Bea");
  stream.push("rer bearer-value\nraw-secret-prefix=");
  stream.push(effectiveSecret.slice(0, 12));
  stream.push(effectiveSecret.slice(12));
  stream.flush();

  const output = writes.join("");
  assert.equal(output.includes("bearer-value"), false);
  assert.equal(output.includes(effectiveSecret), false);
  assert.equal(output.includes("raw-secret-prefix=[redacted-secret]"), true);
});

test("credential-store cleanup failure preserves the primary write error", (t) => {
  const { context, userData } = loadMain(t, { packaged: true });
  const primary = new Error("primary credential rename failure");
  const cleanup = new Error("secondary credential unlink failure");
  const fsImpl = {
    ...fs,
    renameSync: () => { throw primary; },
    unlinkSync: () => { throw cleanup; },
  };
  const Store = evaluate(context, "SecureUsernameStore");
  const store = new Store({ baseDir: userData, safeStorage: {}, fsImpl });
  assert.throws(
    () => store.writeVerified({}),
    (error) => {
      assert.equal(error, primary);
      assert.equal(error.cleanupError, cleanup);
      return true;
    }
  );
});
