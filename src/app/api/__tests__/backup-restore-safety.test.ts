// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { createClient } from "@libsql/client";
import AdmZip from "adm-zip";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";

const authState = vi.hoisted(() => ({
  user: {
    id: 1,
    name: "Backup administrator",
    role: "admin" as const,
    departmentId: null,
    active: 1,
  },
}));

vi.mock("@/lib/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/server")>();
  return {
    ...actual,
    getCurrentUser: async () => authState.user,
    logAudit: vi.fn(async () => undefined),
  };
});

type RawClient = ReturnType<typeof createClient>;
const roots: string[] = [];

function temporaryRoot(label: string): string {
  const root = mkdtempSync(path.join(tmpdir(), `edms-${label}-`));
  roots.push(root);
  return root;
}

async function createCoreDatabase(client: RawClient, schemaVersion = 3): Promise<void> {
  await client.execute("CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT)");
  await client.execute(
    "CREATE TABLE documents (id INTEGER PRIMARY KEY, storage_key TEXT, thumb_key TEXT, marker TEXT)",
  );
  await client.execute(
    "CREATE TABLE document_versions (id INTEGER PRIMARY KEY, document_id INTEGER, storage_key TEXT)",
  );
  await client.execute(`PRAGMA user_version = ${schemaVersion}`);
}

async function bootLiveDatabase() {
  const root = temporaryRoot("lifecycle-live");
  const dataDir = path.join(root, "custom-database-location");
  const dbFile = path.join(dataDir, "configured.sqlite");
  mkdirSync(dataDir, { recursive: true });
  const raw = createClient({ url: `file:${dbFile}` });
  await createCoreDatabase(raw);
  await raw.execute("INSERT INTO users (id, name) VALUES (1, 'live')");
  raw.close();

  vi.resetModules();
  vi.stubEnv("DATABASE_URL", `file:${dbFile}`);
  // Deliberately disagree with DATABASE_URL: lifecycle code must follow the URL.
  vi.stubEnv("EDMS_DATA_DIR", path.join(root, "wrong-default-data"));
  vi.stubEnv("EDMS_STORAGE_DIR", path.join(root, "storage"));
  vi.stubEnv("EDMS_SCRIPTS_DIR", path.join(root, "scripts"));
  const { client, db, dbReady } = await import("@/db");
  await dbReady;
  const { sql } = await import("drizzle-orm");
  return { root, dataDir, dbFile, client, db, sql };
}

function zipWithDatabase(main: Buffer, wal?: Buffer): AdmZip {
  const zip = new AdmZip();
  zip.addFile(
    "manifest.json",
    Buffer.from(JSON.stringify({
      app: "edms-archive",
      parts: [{ id: "database", name: "Database", size: main.length, count: 1 }],
    })),
  );
  zip.addFile("database/edms.db", main);
  if (wal) zip.addFile("database/edms.db-wal", wal);
  return zip;
}

function restoreRequest(zip: AdmZip, parts: string[] = ["database"]): Request {
  const form = new FormData();
  form.append(
    "file",
    new File([Uint8Array.from(zip.toBuffer()).buffer], "backup.zip", { type: "application/zip" }),
  );
  for (const part of parts) form.append("selectedParts", part);
  form.append("confirmRestart", "true");
  return new Request("http://localhost/api/restore", { method: "POST", body: form });
}

function liveFiles(dbFile: string): Record<string, string | null> {
  const result: Record<string, string | null> = {};
  // Readers may update WAL-index locking bytes in SHM; DB/WAL payload bytes and
  // continued SHM presence are the relevant non-destructive restore invariant.
  // A zero-length WAL carries no committed frames and is equivalent to absent
  // for this data-preservation check.
  for (const suffix of ["", "-wal"]) {
    const file = `${dbFile}${suffix}`;
    result[suffix || "main"] = existsSync(file) && statSync(file).size > 0
      ? createHash("sha256").update(readFileSync(file)).digest("hex")
      : null;
  }
  return result;
}

async function standaloneDatabase(root: string, schemaVersion: number): Promise<Buffer> {
  const file = path.join(root, `schema-${schemaVersion}.db`);
  const client = createClient({ url: `file:${file}` });
  await createCoreDatabase(client, schemaVersion);
  client.close();
  return readFileSync(file);
}

afterEach(async () => {
  try {
    const { client } = await import("@/db");
    client.close();
  } catch {
    // A failed boot has no shared client to close.
  }
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

describe("verified backup and non-destructive restore lifecycle", () => {
  it("backs up the DATABASE_URL database, not EDMS_DATA_DIR or a live WAL fallback", async () => {
    const live = await bootLiveDatabase();
    await live.db.run(live.sql`INSERT INTO documents (id, marker) VALUES (1, 'custom-url-row')`);
    const { GET } = await import("@/app/api/backup/route");

    const response = await GET();
    expect(response.status).toBe(200);
    const zip = new AdmZip(Buffer.from(await response.arrayBuffer()));
    const entry = zip.getEntry("database/edms.db");
    expect(entry).not.toBeNull();
    expect(zip.getEntry("database/edms.db-wal")).toBeNull();
    expect(existsSync(path.join(live.root, "wrong-default-data", "edms.db"))).toBe(false);

    const exported = path.join(live.root, "exported.db");
    writeFileSync(exported, entry!.getData());
    const check = createClient({ url: `file:${exported}` });
    const rows = await check.execute("SELECT marker FROM documents WHERE id = 1");
    check.close();
    expect(rows.rows[0]?.marker).toBe("custom-url-row");
  });

  it("rejects an invalid restore without replacing live DB/WAL or losing SHM", async () => {
    const live = await bootLiveDatabase();
    await live.db.run(live.sql`INSERT INTO documents (id, marker) VALUES (2, 'wal-resident')`);
    expect(statSync(`${live.dbFile}-wal`).size).toBeGreaterThan(0);
    const shmExisted = existsSync(`${live.dbFile}-shm`);
    const before = liveFiles(live.dbFile);
    const headerOnly = Buffer.concat([Buffer.from("SQLite format 3\0"), Buffer.alloc(84)]);
    const { POST } = await import("@/app/api/restore/route");

    const response = await POST(restoreRequest(zipWithDatabase(headerOnly)));

    expect(response.status).toBe(400);
    expect(liveFiles(live.dbFile)).toEqual(before);
    expect(existsSync(`${live.dbFile}-shm`)).toBe(shmExisted);
    expect(existsSync(path.join(live.dataDir, "restore-pending.json"))).toBe(false);
    const remaining = await live.db.all<{ marker: string }>(live.sql`SELECT marker FROM documents`);
    expect(remaining.map((row) => row.marker)).toContain("wal-resident");
  });

  it("rejects a future user_version after opening the staged SQLite file", async () => {
    const live = await bootLiveDatabase();
    const { TARGET_SCHEMA_VERSION } = await import("@/lib/upgrade-engine");
    const future = await standaloneDatabase(live.root, TARGET_SCHEMA_VERSION + 1);
    const before = liveFiles(live.dbFile);
    const { POST } = await import("@/app/api/restore/route");

    const response = await POST(restoreRequest(zipWithDatabase(future)));

    expect(response.status).toBe(400);
    expect(liveFiles(live.dbFile)).toEqual(before);
    expect(existsSync(path.join(live.dataDir, "restore-pending.json"))).toBe(false);
  });

  it("rejects corrupt bytes even when they carry a full SQLite-looking header", async () => {
    const live = await bootLiveDatabase();
    const corrupt = Buffer.alloc(4096, 0x5a);
    Buffer.from("SQLite format 3\0").copy(corrupt, 0);
    corrupt.writeUInt16BE(4096, 16);
    const before = liveFiles(live.dbFile);
    const { POST } = await import("@/app/api/restore/route");

    const response = await POST(restoreRequest(zipWithDatabase(corrupt)));

    expect(response.status).toBe(400);
    expect(liveFiles(live.dbFile)).toEqual(before);
    expect(existsSync(path.join(live.dataDir, "restore-pending.json"))).toBe(false);
  });

  it("aborts on VACUUM INTO failure without creating a raw-copy snapshot", async () => {
    const live = await bootLiveDatabase();
    const execute = live.client.execute.bind(live.client);
    vi.spyOn(live.client, "execute").mockImplementation(((statement: { sql?: string } | string) => {
      const text = typeof statement === "string" ? statement : statement.sql ?? "";
      if (text.startsWith("VACUUM INTO")) throw new Error("injected VACUUM failure");
      return execute(statement as never);
    }) as typeof live.client.execute);
    const { createPreUpgradeSnapshot, resolveDataPaths } = await import("@/lib/upgrade-engine");

    await expect(createPreUpgradeSnapshot("failure-test")).rejects.toThrow(/VACUUM INTO/);
    const backups = resolveDataPaths().backupsDir;
    expect(readdirSync(backups).filter((name) => name.endsWith(".db"))).toEqual([]);

    const { GET } = await import("@/app/api/backup/route");
    const response = await GET();
    expect(response.status).toBe(500);
    expect(readdirSync(backups).filter((name) => name.endsWith(".db"))).toEqual([]);
  });

  it("stages and validates a valid legacy DB+WAL generation without applying it live", async () => {
    const live = await bootLiveDatabase();
    const legacyDir = path.join(live.root, "legacy");
    mkdirSync(legacyDir);
    const legacyDb = path.join(legacyDir, "legacy.db");
    const writer = createClient({ url: `file:${legacyDb}` });
    await writer.execute("PRAGMA journal_mode = WAL");
    await createCoreDatabase(writer, 0);
    const reader = createClient({ url: `file:${legacyDb}` });
    await reader.execute("SELECT count(*) FROM users");
    await writer.execute("INSERT INTO documents (id, marker) VALUES (7, 'wal-only-legacy')");
    expect(statSync(`${legacyDb}-wal`).size).toBeGreaterThan(0);

    const mainCopy = path.join(legacyDir, "archive-main.db");
    const walCopy = `${mainCopy}-wal`;
    copyFileSync(legacyDb, mainCopy);
    copyFileSync(`${legacyDb}-wal`, walCopy);
    reader.close();
    writer.close();
    const before = liveFiles(live.dbFile);
    const { POST } = await import("@/app/api/restore/route");

    const response = await POST(
      restoreRequest(zipWithDatabase(readFileSync(mainCopy), readFileSync(walCopy))),
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.applied).toEqual([]);
    expect(body.restartRequired).toBe(true);
    expect(liveFiles(live.dbFile)).toEqual(before);
    const manifest = JSON.parse(readFileSync(path.join(live.dataDir, "restore-pending.json"), "utf8"));
    expect(manifest.parts).toEqual(["database"]);
    expect(manifest.pendingDb).not.toBe(live.dbFile);
    expect(manifest.pendingDb.startsWith(manifest.stagingDir + path.sep)).toBe(true);
    expect(manifest.configPath).toBeNull();

    const staged = createClient({ url: `file:${manifest.pendingDb}` });
    const rows = await staged.execute("SELECT marker FROM documents WHERE id = 7");
    staged.close();
    expect(rows.rows[0]?.marker).toBe("wal-only-legacy");
    const liveRows = await live.db.all<{ marker: string }>(live.sql`SELECT marker FROM documents`);
    expect(liveRows.map((row) => row.marker)).not.toContain("wal-only-legacy");
  });

  it("stages storage/scripts without merging them into live directories", async () => {
    const live = await bootLiveDatabase();
    const liveStorage = path.join(live.root, "storage");
    const liveScripts = path.join(live.root, "scripts");
    mkdirSync(liveStorage, { recursive: true });
    mkdirSync(liveScripts, { recursive: true });
    writeFileSync(path.join(liveStorage, "keep.txt"), "keep");
    const zip = new AdmZip();
    zip.addFile("manifest.json", Buffer.from(JSON.stringify({
      app: "edms-archive",
      parts: [
        { id: "storage", name: "Storage", size: 8, count: 1 },
        { id: "scripts", name: "Scripts", size: 8, count: 1 },
      ],
    })));
    zip.addFile("storage/documents/new.txt", Buffer.from("new file"));
    zip.addFile("scripts/new.ps1", Buffer.from("new script"));
    const { POST } = await import("@/app/api/restore/route");

    const response = await POST(restoreRequest(zip, ["storage", "scripts"]));

    expect(response.status).toBe(200);
    expect(readFileSync(path.join(liveStorage, "keep.txt"), "utf8")).toBe("keep");
    expect(existsSync(path.join(liveStorage, "documents", "new.txt"))).toBe(false);
    expect(existsSync(path.join(liveScripts, "new.ps1"))).toBe(false);
    const manifest = JSON.parse(readFileSync(path.join(live.dataDir, "restore-pending.json"), "utf8"));
    expect(manifest.parts).toEqual(["storage", "scripts"]);
    expect(manifest.pendingDb).toBeNull();
    expect(manifest.configPath).toBeNull();
    expect(readFileSync(path.join(manifest.stagingDir, "storage", "documents", "new.txt"), "utf8")).toBe("new file");
    expect(readFileSync(path.join(manifest.stagingDir, "scripts", "new.ps1"), "utf8")).toBe("new script");
  });

  it("rejects an existing pending operation instead of overwriting it", async () => {
    const live = await bootLiveDatabase();
    const pendingFile = path.join(live.dataDir, "restore-pending.json");
    writeFileSync(pendingFile, "{\"operationId\":\"keep-me\"}\n");
    const database = await standaloneDatabase(live.root, 3);
    const { POST } = await import("@/app/api/restore/route");

    const response = await POST(restoreRequest(zipWithDatabase(database)));

    expect(response.status).toBe(409);
    expect(readFileSync(pendingFile, "utf8")).toBe("{\"operationId\":\"keep-me\"}\n");
  });
});
