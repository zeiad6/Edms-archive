// @vitest-environment node
// Regression test: a database with a future user_version must be rejected
// before any migration write. The main database file is expected to stay
// unchanged; WAL/SHM sidecars are not asserted here because opening the
// database can create them without migrating the schema.
import { describe, it, expect, vi, afterAll } from "vitest";
import { createClient } from "@libsql/client";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const root = mkdtempSync(path.join(tmpdir(), "edms-future-schema-"));
const dataDir = path.join(root, "data");
const dbFile = path.join(dataDir, "edms.db").replace(/\\/g, "/");

afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

async function createFutureSchemaDatabase(): Promise<void> {
  // Minimal valid current-schema database (schema version 5)
  const { mkdirSync } = await import("node:fs");
  mkdirSync(dataDir, { recursive: true });

  const rawClient = createClient({ url: `file:${dbFile}` });
  try {
    // Create current target schema (version 5)
    await rawClient.execute(`
      CREATE TABLE departments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        name_en TEXT,
        code TEXT,
        description TEXT,
        color TEXT NOT NULL DEFAULT '#4f46e5',
        created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP)
      )
    `);
    await rawClient.execute(`
      CREATE TABLE users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        username TEXT NOT NULL UNIQUE,
        email TEXT NOT NULL UNIQUE,
        password_hash TEXT,
        must_change_password INTEGER NOT NULL DEFAULT 0,
        job_title TEXT,
        role TEXT NOT NULL DEFAULT 'staff' CHECK(role IN ('admin','manager','staff')),
        department_id INTEGER REFERENCES departments(id),
        avatar_color TEXT NOT NULL DEFAULT '#4f46e5',
        active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP)
      )
    `);
    await rawClient.execute("CREATE UNIQUE INDEX IF NOT EXISTS users_username_idx ON users(username COLLATE NOCASE)");
    await rawClient.execute(`
      CREATE TABLE folders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        parent_id INTEGER,
        department_id INTEGER REFERENCES departments(id),
        description TEXT,
        created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP)
      )
    `);
    await rawClient.execute(`
      CREATE TABLE tags (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE,
        color TEXT NOT NULL DEFAULT '#64748b'
      )
    `);
    await rawClient.execute(`
      CREATE TABLE doc_types (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE,
        name_en TEXT,
        color TEXT NOT NULL DEFAULT '#64748b',
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP)
      )
    `);
    await rawClient.execute(`
      CREATE TABLE documents (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        description TEXT,
        doc_number TEXT,
        doc_type TEXT,
        doc_type_id INTEGER REFERENCES doc_types(id),
        status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('draft','pending_review','active','archived')),
        confidential INTEGER NOT NULL DEFAULT 0,
        storage_key TEXT NOT NULL,
        thumb_key TEXT,
        original_name TEXT NOT NULL,
        file_name TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        file_ext TEXT,
        file_size INTEGER NOT NULL,
        page_count INTEGER DEFAULT 1,
        content_text TEXT,
        ocr_text TEXT,
        ocr_processed INTEGER NOT NULL DEFAULT 0,
        department_id INTEGER REFERENCES departments(id),
        folder_id INTEGER REFERENCES folders(id),
        version INTEGER NOT NULL DEFAULT 1,
        doc_date TEXT,
        keywords TEXT,
        source TEXT,
        notes TEXT,
        uploaded_by_id INTEGER NOT NULL REFERENCES users(id),
        deleted_at TEXT,
        deleted_by_id INTEGER REFERENCES users(id),
        created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
        updated_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP)
      )
    `);
    await rawClient.execute(`
      CREATE VIRTUAL TABLE IF NOT EXISTS documents_fts USING fts5(
        title, description, content_text, ocr_text, content='documents', content_rowid='id'
      )
    `);
    await rawClient.execute(`
      CREATE TABLE document_tags (
        document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
        PRIMARY KEY (document_id, tag_id)
      )
    `);
    await rawClient.execute(`
      CREATE TABLE document_versions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        version INTEGER NOT NULL,
        storage_key TEXT NOT NULL,
        original_name TEXT NOT NULL,
        file_size INTEGER NOT NULL,
        note TEXT,
        uploaded_by_id INTEGER NOT NULL REFERENCES users(id),
        created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP)
      )
    `);
    await rawClient.execute(`
      CREATE TABLE ocr_jobs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        storage_key TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','running','done','failed')),
        attempts INTEGER NOT NULL DEFAULT 0,
        lease_owner TEXT,
        lease_expires_at TEXT,
        last_error TEXT,
        created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
        updated_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
        UNIQUE(document_id, storage_key)
      )
    `);
    await rawClient.execute(`
      CREATE TABLE audit_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER REFERENCES users(id),
        user_name TEXT,
        action TEXT NOT NULL,
        entity_type TEXT,
        entity_id INTEGER,
        details TEXT,
        created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP)
      )
    `);
    await rawClient.execute(`
      CREATE TABLE approval_requests (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        requested_by_id INTEGER NOT NULL REFERENCES users(id),
        assigned_to_id INTEGER NOT NULL REFERENCES users(id),
        status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
        comment TEXT,
        response_note TEXT,
        responded_at TEXT,
        created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
        updated_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP)
      )
    `);
    await rawClient.execute(`
      CREATE TABLE notifications (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id),
        type TEXT NOT NULL CHECK(type IN ('approval_requested','approval_approved','approval_rejected')),
        title TEXT NOT NULL,
        message TEXT NOT NULL,
        document_id INTEGER REFERENCES documents(id) ON DELETE SET NULL,
        reference_id INTEGER,
        read_at TEXT,
        created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP)
      )
    `);
    await rawClient.execute(`
      CREATE TABLE signatures (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id),
        label TEXT DEFAULT 'توقيع',
        data_url TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP)
      )
    `);
    await rawClient.execute(`
      CREATE TABLE document_templates (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        description TEXT,
        title_pattern TEXT NOT NULL DEFAULT '{{title}}',
        department_id INTEGER REFERENCES departments(id),
        folder_id INTEGER REFERENCES folders(id),
        doc_type TEXT,
        default_tags TEXT,
        status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('draft','active','archived')),
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_by_id INTEGER REFERENCES users(id),
        created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
        updated_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP)
      )
    `);
    await rawClient.execute(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id),
        actor_id INTEGER NOT NULL REFERENCES users(id),
        created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
        expires_at TEXT NOT NULL,
        revoked_at TEXT
      )
    `);

    // Insert one user so the DB has data
    await rawClient.execute(`
      INSERT INTO departments (id, name, code) VALUES (1, 'Test Dept', 'TEST')
    `);
    await rawClient.execute(`
      INSERT INTO users (id, name, username, email, role, department_id, password_hash, must_change_password)
      VALUES (1, 'Test Admin', 'admin', 'admin@test.local', 'admin', 1, 'scrypt$hash', 0)
    `);

    // Set user_version to 6 (future - higher than TARGET_SCHEMA_VERSION = 5)
    await rawClient.execute("PRAGMA user_version = 6");

    // Record app version as current (1.1.0) so the upgrade logic sees a version mismatch
    writeFileSync(
      path.join(dataDir, "app-version.json"),
      JSON.stringify({ version: "1.1.0", schemaVersion: 6, updatedAt: new Date().toISOString() }),
      "utf8",
    );
  } finally {
    rawClient.close();
  }
}

describe("future-schema rejection (user_version > TARGET_SCHEMA_VERSION)", () => {
  it("rejects boot with a clear message, makes no writes, and leaves database intact", async () => {
    await createFutureSchemaDatabase();

    // Capture the database file size before boot attempt
    const { statSync } = await import("node:fs");
    const sizeBefore = statSync(dbFile).size;

    vi.resetModules();
    vi.stubEnv("DATABASE_URL", `file:${dbFile}`);
    vi.stubEnv("EDMS_DATA_DIR", dataDir);
    vi.stubEnv("EDMS_STORAGE_DIR", path.join(root, "storage"));

    const { ensureSeeded } = await import("@/lib/seed");

    // The boot must throw before any migration transaction starts
    await expect(ensureSeeded()).rejects.toThrow(/أحدث.*مدعوم|newer.*supported/i);

    // Verify the main database file was not migrated or written by the
    // rejection path. WAL/SHM sidecars are intentionally not asserted.
    const sizeAfter = statSync(dbFile).size;
    expect(sizeAfter).toBe(sizeBefore);

    // Verify user_version is still 6 (not downgraded)
    const { createClient } = await import("@libsql/client");
    const verifyClient = createClient({ url: `file:${dbFile}` });
    try {
      const result = await verifyClient.execute("PRAGMA user_version");
      const userVersion = Number(Object.values(result.rows[0] ?? {})[0] ?? 0);
      expect(userVersion).toBe(6);
    } finally {
      verifyClient.close();
    }

    // Verify app-version.json was not overwritten
    const { readFileSync } = await import("node:fs");
    const versionContent = readFileSync(path.join(dataDir, "app-version.json"), "utf8");
    const parsed = JSON.parse(versionContent);
    expect(parsed.schemaVersion).toBe(6);
  });
});