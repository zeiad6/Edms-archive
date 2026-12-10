import { db, dbReady, client, applyConnectionPragmas } from "@/db";
import {
  departments,
  users,
  folders,
  tags,
  docTypes,
  documents,
  documentTags,
  documentVersions,
  auditLogs,
  approvalRequests,
} from "@/db/schema";
import { ensureStorage, writeKey, genKey } from "@/lib/server";
import { makeScanSvg } from "@/lib/doc-svg";
import { generateOneTimePassword, hashPassword, verifyPassword } from "@/lib/password";
import {
  putBootstrapCredentials,
  removeBootstrapCredentials,
  type BootstrapCredential,
} from "@/lib/bootstrap-credentials";
import { APP_VERSION } from "@/lib/version";
import {
  TARGET_SCHEMA_VERSION,
  compareSemver,
  createPreUpgradeSnapshot,
  getSchemaUserVersion,
  readRecordedAppVersion,
  verifyDatabaseIntegrity,
  writeRecordedAppVersion,
} from "@/lib/upgrade-engine";
import { eq, sql } from "drizzle-orm";

let running: Promise<void> | null = null;

interface DocSpec {
  title: string;
  docNumber: string;
  docType: string;
  status: "active" | "pending_review" | "archived" | "draft";
  confidential?: boolean;
  dept: number;
  folder: number;
  uploader: number;
  daysAgo: number;
  tags: number[];
  kind: "memo" | "invoice" | "contract" | "letter" | "report";
  body: string[];
  ocr: string;
  asPdf?: boolean;
}

function buildPdf(title: string, lines: string[]): Buffer {
  const esc = (s: string) =>
    s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  const parts = ["BT", "/F1 22 Tf", "60 770 Td", "26 TL", `(${esc(title)}) Tj`];
  for (const l of lines) parts.push("T*", "/F1 13 Tf", `(${esc(l)}) Tj`);
  parts.push("ET");
  const contentStr = parts.join("\n");
  const objs: string[] = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>`,
    `<< /Length ${Buffer.byteLength(contentStr, "latin1")} >>\nstream\n${contentStr}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let body = "%PDF-1.4\n%\u00E2\u00E3\u00CF\u00F3\n";
  const offsets: number[] = [];
  for (let i = 0; i < objs.length; i++) {
    offsets[i] = Buffer.byteLength(body, "latin1");
    body += `${i + 1} 0 obj\n${objs[i]}\nendobj\n`;
  }
  const xrefStart = Buffer.byteLength(body, "latin1");
  let xref = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) xref += `${String(off).padStart(10, "0")} 00000 n \n`;
  const trailer = `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF`;
  return Buffer.from(body + xref + trailer, "latin1");
}

const DDL = [
  `CREATE TABLE IF NOT EXISTS departments (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, name_en TEXT, code TEXT, description TEXT, color TEXT NOT NULL DEFAULT '#4f46e5', created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP))`,
  `CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, username TEXT NOT NULL UNIQUE, email TEXT NOT NULL UNIQUE, password_hash TEXT, must_change_password INTEGER NOT NULL DEFAULT 0, job_title TEXT, role TEXT NOT NULL DEFAULT 'staff' CHECK(role IN ('admin','manager','staff')), department_id INTEGER REFERENCES departments(id), avatar_color TEXT NOT NULL DEFAULT '#4f46e5', active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP))`,
  `CREATE TABLE IF NOT EXISTS folders (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, parent_id INTEGER, department_id INTEGER REFERENCES departments(id), description TEXT, created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP))`,
  `CREATE INDEX IF NOT EXISTS folders_parent_idx ON folders(parent_id)`,
  `CREATE INDEX IF NOT EXISTS folders_dept_idx ON folders(department_id)`,
  `CREATE INDEX IF NOT EXISTS users_dept_idx ON users(department_id)`,
  `CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), actor_id INTEGER NOT NULL REFERENCES users(id), created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP), expires_at TEXT NOT NULL, revoked_at TEXT)`,
  `CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions(user_id)`,
  `CREATE INDEX IF NOT EXISTS sessions_actor_idx ON sessions(actor_id)`,
  `CREATE INDEX IF NOT EXISTS sessions_expires_idx ON sessions(expires_at)`,
  `CREATE TABLE IF NOT EXISTS tags (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, color TEXT NOT NULL DEFAULT '#64748b')`,
  `CREATE TABLE IF NOT EXISTS doc_types (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, name_en TEXT, color TEXT NOT NULL DEFAULT '#64748b', sort_order INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP))`,
  `CREATE INDEX IF NOT EXISTS doc_types_sort_idx ON doc_types(sort_order)`,
  `CREATE TABLE IF NOT EXISTS documents (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, description TEXT, doc_number TEXT, doc_type TEXT, doc_type_id INTEGER REFERENCES doc_types(id), status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('draft','pending_review','active','archived')), confidential INTEGER NOT NULL DEFAULT 0, storage_key TEXT NOT NULL, thumb_key TEXT, original_name TEXT NOT NULL, file_name TEXT NOT NULL, mime_type TEXT NOT NULL, file_ext TEXT, file_size INTEGER NOT NULL, page_count INTEGER DEFAULT 1, content_text TEXT, ocr_text TEXT, ocr_processed INTEGER NOT NULL DEFAULT 0, department_id INTEGER REFERENCES departments(id), folder_id INTEGER REFERENCES folders(id), version INTEGER NOT NULL DEFAULT 1, doc_date TEXT, keywords TEXT, source TEXT, notes TEXT, uploaded_by_id INTEGER NOT NULL REFERENCES users(id), deleted_at TEXT, deleted_by_id INTEGER REFERENCES users(id), created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP), updated_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP))`,
  `CREATE INDEX IF NOT EXISTS documents_dept_idx ON documents(department_id)`,
  `CREATE INDEX IF NOT EXISTS documents_folder_idx ON documents(folder_id)`,
  `CREATE INDEX IF NOT EXISTS documents_status_idx ON documents(status)`,
  `CREATE INDEX IF NOT EXISTS documents_uploader_idx ON documents(uploaded_by_id)`,
  `CREATE INDEX IF NOT EXISTS documents_created_at_idx ON documents(created_at)`,
  `CREATE INDEX IF NOT EXISTS documents_updated_at_idx ON documents(updated_at)`,
  `CREATE INDEX IF NOT EXISTS documents_doc_date_idx ON documents(doc_date)`,
  `CREATE VIRTUAL TABLE IF NOT EXISTS documents_fts USING fts5(title, description, content_text, ocr_text, content='documents', content_rowid='id')`,
  `CREATE TRIGGER IF NOT EXISTS documents_fts_ai AFTER INSERT ON documents BEGIN INSERT INTO documents_fts(rowid, title, description, content_text, ocr_text) VALUES (new.id, new.title, new.description, new.content_text, new.ocr_text); END`,
  `CREATE TRIGGER IF NOT EXISTS documents_fts_ad AFTER DELETE ON documents BEGIN DELETE FROM documents_fts WHERE rowid = old.id; END`,
  `CREATE TRIGGER IF NOT EXISTS documents_fts_au AFTER UPDATE OF title, description, content_text, ocr_text ON documents BEGIN DELETE FROM documents_fts WHERE rowid = old.id; INSERT INTO documents_fts(rowid, title, description, content_text, ocr_text) VALUES (new.id, new.title, new.description, new.content_text, new.ocr_text); END`,
  `CREATE TABLE IF NOT EXISTS document_tags (document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE, tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE, PRIMARY KEY (document_id, tag_id))`,
  `CREATE INDEX IF NOT EXISTS doctags_tag_idx ON document_tags(tag_id)`,
  `CREATE TABLE IF NOT EXISTS document_versions (id INTEGER PRIMARY KEY AUTOINCREMENT, document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE, version INTEGER NOT NULL, storage_key TEXT NOT NULL, original_name TEXT NOT NULL, file_size INTEGER NOT NULL, note TEXT, uploaded_by_id INTEGER NOT NULL REFERENCES users(id), created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP))`,
  `CREATE INDEX IF NOT EXISTS versions_doc_idx ON document_versions(document_id)`,
  `CREATE TABLE IF NOT EXISTS ocr_jobs (id INTEGER PRIMARY KEY AUTOINCREMENT, document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE, storage_key TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','running','done','failed')), attempts INTEGER NOT NULL DEFAULT 0, lease_owner TEXT, lease_expires_at TEXT, last_error TEXT, created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP), updated_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP), UNIQUE(document_id, storage_key))`,
  `CREATE INDEX IF NOT EXISTS ocr_jobs_document_idx ON ocr_jobs(document_id)`,
  `CREATE INDEX IF NOT EXISTS ocr_jobs_status_lease_idx ON ocr_jobs(status, lease_expires_at)`,
  `CREATE TABLE IF NOT EXISTS audit_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER REFERENCES users(id), user_name TEXT, action TEXT NOT NULL, entity_type TEXT, entity_id INTEGER, details TEXT, created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP))`,
  `CREATE INDEX IF NOT EXISTS audit_entity_idx ON audit_logs(entity_type, entity_id)`,
  `CREATE INDEX IF NOT EXISTS audit_user_idx ON audit_logs(user_id)`,
  `CREATE INDEX IF NOT EXISTS audit_created_at_idx ON audit_logs(created_at)`,
  `CREATE TABLE IF NOT EXISTS approval_requests (id INTEGER PRIMARY KEY AUTOINCREMENT, document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE, requested_by_id INTEGER NOT NULL REFERENCES users(id), assigned_to_id INTEGER NOT NULL REFERENCES users(id), status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')), comment TEXT, response_note TEXT, responded_at TEXT, created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP), updated_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP))`,
  `CREATE INDEX IF NOT EXISTS approval_doc_idx ON approval_requests(document_id)`,
  `CREATE INDEX IF NOT EXISTS approval_assigned_idx ON approval_requests(assigned_to_id)`,
  `CREATE INDEX IF NOT EXISTS approval_status_idx ON approval_requests(status)`,
  `CREATE INDEX IF NOT EXISTS approval_created_at_idx ON approval_requests(created_at)`,
  `CREATE TABLE IF NOT EXISTS notifications (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id), type TEXT NOT NULL CHECK(type IN ('approval_requested','approval_approved','approval_rejected')), title TEXT NOT NULL, message TEXT NOT NULL, document_id INTEGER REFERENCES documents(id) ON DELETE SET NULL, reference_id INTEGER, read_at TEXT, created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP))`,
  `CREATE INDEX IF NOT EXISTS notif_user_idx ON notifications(user_id)`,
  `CREATE INDEX IF NOT EXISTS notif_read_idx ON notifications(user_id, read_at)`,
  `CREATE INDEX IF NOT EXISTS notif_created_at_idx ON notifications(created_at)`,
  `CREATE TABLE IF NOT EXISTS signatures (id INTEGER PRIMARY KEY AUTOINCREMENT, document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE, user_id INTEGER NOT NULL REFERENCES users(id), label TEXT DEFAULT 'توقيع', data_url TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP))`,
  `CREATE INDEX IF NOT EXISTS sig_doc_idx ON signatures(document_id)`,
  `CREATE INDEX IF NOT EXISTS sig_user_idx ON signatures(user_id)`,
  `CREATE TABLE IF NOT EXISTS document_templates (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, description TEXT, title_pattern TEXT NOT NULL DEFAULT '{{title}}', department_id INTEGER REFERENCES departments(id), folder_id INTEGER REFERENCES folders(id), doc_type TEXT, default_tags TEXT, status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('draft','active','archived')), sort_order INTEGER NOT NULL DEFAULT 0, created_by_id INTEGER REFERENCES users(id), created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP), updated_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP))`,
  `CREATE INDEX IF NOT EXISTS templates_status_idx ON document_templates(status)`,
  `CREATE INDEX IF NOT EXISTS templates_sort_idx ON document_templates(sort_order)`,
];

async function getTableColumns(tableName: string): Promise<Set<string>> {
  const rows = (await db.all(sql.raw(`PRAGMA table_info("${tableName}")`))) as Array<{ name: string }>;
  return new Set(rows.map((r) => r.name));
}

interface NumberedMigration {
  version: number;
  description: string;
  up: () => Promise<void>;
}

/**
 * Backfill legacy usernames and resolve case-insensitive collisions by ascending
 * user id. The first account keeps its name; later accounts receive `_<id>`
 * (and a numeric suffix in the unlikely event that is also occupied). No rows
 * are discarded to satisfy the unique index.
 */
async function reconcileUsernames(): Promise<void> {
  const rows = (await db.all(
    sql`SELECT id, email, username FROM users ORDER BY id ASC`,
  )) as Array<{ id: number; email: string | null; username: string | null }>;
  const used = new Set<string>();
  for (const row of rows) {
    const existing = row.username?.trim() ?? "";
    const emailLocal = row.email?.includes("@") ? row.email.split("@", 1)[0]?.trim() : "";
    const base = existing || emailLocal || `user_${row.id}`;
    let candidate = base;
    let suffix = 2;
    while (used.has(candidate.toLowerCase())) {
      candidate = `${base}_${row.id}${suffix === 2 ? "" : `_${suffix}`}`;
      suffix += 1;
    }
    if (candidate !== row.username) {
      await client.execute({
        sql: "UPDATE users SET username = ? WHERE id = ?",
        args: [candidate, row.id],
      });
    }
    used.add(candidate.toLowerCase());
  }
}

const MIGRATIONS: NumberedMigration[] = [
  {
    version: 1,
    description: "Base schema DDL + users authentication columns (password_hash, must_change_password, username)",
    up: async () => {
      for (const stmt of DDL) {
        await client.execute(stmt);
      }
      const userCols = await getTableColumns("users");
      if (!userCols.has("password_hash")) {
        await client.execute("ALTER TABLE users ADD COLUMN password_hash TEXT");
      }
      if (!userCols.has("must_change_password")) {
        await client.execute("ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0");
      }
      if (!userCols.has("username")) {
        await client.execute("ALTER TABLE users ADD COLUMN username TEXT");
      }
      // Backfill and de-duplicate BEFORE adding the unique index. Older code
      // created the index first and failed on duplicate email local-parts.
      await reconcileUsernames();
      await client.execute("CREATE UNIQUE INDEX IF NOT EXISTS users_username_idx ON users(username COLLATE NOCASE)");
    },
  },
  {
    version: 2,
    description: "Additive documents soft-delete and metadata columns (deleted_at, deleted_by_id, keywords, source, notes, doc_type, doc_type_id)",
    up: async () => {
      const docCols = await getTableColumns("documents");
      if (!docCols.has("doc_type")) {
        await client.execute("ALTER TABLE documents ADD COLUMN doc_type TEXT");
      }
      if (!docCols.has("doc_type_id")) {
        await client.execute("ALTER TABLE documents ADD COLUMN doc_type_id INTEGER REFERENCES doc_types(id)");
      }
      if (!docCols.has("deleted_at")) {
        await client.execute("ALTER TABLE documents ADD COLUMN deleted_at TEXT");
      }
      if (!docCols.has("deleted_by_id")) {
        await client.execute("ALTER TABLE documents ADD COLUMN deleted_by_id INTEGER REFERENCES users(id)");
      }
      if (!docCols.has("keywords")) {
        await client.execute("ALTER TABLE documents ADD COLUMN keywords TEXT");
      }
      if (!docCols.has("source")) {
        await client.execute("ALTER TABLE documents ADD COLUMN source TEXT");
      }
      if (!docCols.has("notes")) {
        await client.execute("ALTER TABLE documents ADD COLUMN notes TEXT");
      }
      await client.execute("CREATE INDEX IF NOT EXISTS documents_deleted_at_idx ON documents(deleted_at)");
      await client.execute("CREATE INDEX IF NOT EXISTS documents_type_idx ON documents(doc_type)");
      await client.execute("CREATE INDEX IF NOT EXISTS documents_doc_type_id_idx ON documents(doc_type_id)");
    },
  },
  {
    version: 3,
    description: "Additive documents.ocr_text column + repair literal CURRENT_TIMESTAMP defaults + backfill doc_type_id",
    up: async () => {
      const docCols = await getTableColumns("documents");
      if (!docCols.has("ocr_text")) {
        await client.execute("ALTER TABLE documents ADD COLUMN ocr_text TEXT");
      }

      // Repair any legacy rows where literal string 'CURRENT_TIMESTAMP' was stored
      const tablesWithCreatedAt = [
        "departments",
        "users",
        "folders",
        "doc_types",
        "documents",
        "document_versions",
        "audit_logs",
        "approval_requests",
        "notifications",
        "signatures",
        "document_templates",
      ];
      for (const tbl of tablesWithCreatedAt) {
        await client.execute(
          `UPDATE "${tbl}" SET created_at = datetime('now') WHERE created_at = 'CURRENT_TIMESTAMP'`,
        );
      }
      const tablesWithUpdatedAt = ["documents", "approval_requests", "document_templates"];
      for (const tbl of tablesWithUpdatedAt) {
        await client.execute(
          `UPDATE "${tbl}" SET updated_at = COALESCE(NULLIF(created_at, 'CURRENT_TIMESTAMP'), datetime('now')) WHERE updated_at = 'CURRENT_TIMESTAMP'`,
        );
      }

      // Backfill doc_type_id for documents created before doc_types existed
      await client.execute(`
        UPDATE documents
        SET doc_type_id = (SELECT id FROM doc_types WHERE doc_types.name = documents.doc_type)
        WHERE doc_type_id IS NULL AND doc_type IS NOT NULL
          AND EXISTS (SELECT 1 FROM doc_types WHERE doc_types.name = documents.doc_type)
      `);
    },
  },
  {
    version: 4,
    description: "Server-side authentication sessions with effective user, real actor, expiry and revocation",
    up: async () => {
      await client.execute(`CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id),
        actor_id INTEGER NOT NULL REFERENCES users(id),
        created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
        expires_at TEXT NOT NULL,
        revoked_at TEXT
      )`);
      await client.execute("CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions(user_id)");
      await client.execute("CREATE INDEX IF NOT EXISTS sessions_actor_idx ON sessions(actor_id)");
      await client.execute("CREATE INDEX IF NOT EXISTS sessions_expires_idx ON sessions(expires_at)");
    },
  },
  {
    version: 5,
    description: "Durable OCR jobs and transactionally maintained persistent FTS5",
    up: async () => {
      await client.execute(`CREATE TABLE IF NOT EXISTS ocr_jobs (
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
      )`);
      await client.execute("CREATE INDEX IF NOT EXISTS ocr_jobs_document_idx ON ocr_jobs(document_id)");
      await client.execute("CREATE INDEX IF NOT EXISTS ocr_jobs_status_lease_idx ON ocr_jobs(status, lease_expires_at)");
      await client.execute(`CREATE VIRTUAL TABLE IF NOT EXISTS documents_fts USING fts5(
        title, description, content_text, ocr_text, content='documents', content_rowid='id'
      )`);
      await client.execute("DELETE FROM documents_fts");
      await client.execute(`
        INSERT INTO documents_fts(rowid, title, description, content_text, ocr_text)
        SELECT id, title, description, content_text, ocr_text FROM documents
      `);
      await client.execute(`CREATE TRIGGER IF NOT EXISTS documents_fts_ai AFTER INSERT ON documents BEGIN
        INSERT INTO documents_fts(rowid, title, description, content_text, ocr_text)
        VALUES (new.id, new.title, new.description, new.content_text, new.ocr_text);
      END`);
      await client.execute(`CREATE TRIGGER IF NOT EXISTS documents_fts_ad AFTER DELETE ON documents BEGIN
        DELETE FROM documents_fts WHERE rowid = old.id;
      END`);
      await client.execute(`CREATE TRIGGER IF NOT EXISTS documents_fts_au AFTER UPDATE OF title, description, content_text, ocr_text ON documents BEGIN
        DELETE FROM documents_fts WHERE rowid = old.id;
        INSERT INTO documents_fts(rowid, title, description, content_text, ocr_text)
        VALUES (new.id, new.title, new.description, new.content_text, new.ocr_text);
      END`);
      await client.execute(`
        INSERT OR IGNORE INTO ocr_jobs(document_id, storage_key, status, attempts, created_at, updated_at)
        SELECT id, storage_key, CASE WHEN ocr_processed = -1 THEN 'failed' ELSE 'pending' END,
          0, created_at, updated_at FROM documents WHERE ocr_processed IN (0, -1)
      `);
    },
  },
];

// The integrator moves TARGET_SCHEMA_VERSION to 4 with this series. Using the
// highest local migration as a floor keeps this change self-consistent before
// that one-line integration lands, without editing the shared upgrade module.
const LATEST_SCHEMA_VERSION = Math.max(
  TARGET_SCHEMA_VERSION,
  ...MIGRATIONS.map((migration) => migration.version),
);

async function reconcileAdditiveSchema(): Promise<void> {
  // Reconcile safe idempotent objects even when user_version is current. This
  // repairs interrupted initialization without re-running historical data migrations.
  for (const stmt of DDL) await client.execute(stmt);

  const userCols = await getTableColumns("users");
  if (!userCols.has("password_hash")) await client.execute("ALTER TABLE users ADD COLUMN password_hash TEXT");
  if (!userCols.has("must_change_password")) {
    await client.execute("ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0");
  }
  if (!userCols.has("username")) await client.execute("ALTER TABLE users ADD COLUMN username TEXT");
  await reconcileUsernames();
  await client.execute("CREATE UNIQUE INDEX IF NOT EXISTS users_username_idx ON users(username COLLATE NOCASE)");

  const docCols = await getTableColumns("documents");
  const additiveColumns: Array<[string, string]> = [
    ["doc_type", "TEXT"],
    ["doc_type_id", "INTEGER REFERENCES doc_types(id)"],
    ["deleted_at", "TEXT"],
    ["deleted_by_id", "INTEGER REFERENCES users(id)"],
    ["keywords", "TEXT"],
    ["source", "TEXT"],
    ["notes", "TEXT"],
    ["ocr_text", "TEXT"],
  ];
  for (const [name, definition] of additiveColumns) {
    if (!docCols.has(name)) await client.execute(`ALTER TABLE documents ADD COLUMN ${name} ${definition}`);
  }
  await client.execute("CREATE INDEX IF NOT EXISTS documents_deleted_at_idx ON documents(deleted_at)");
  await client.execute("CREATE INDEX IF NOT EXISTS documents_type_idx ON documents(doc_type)");
  await client.execute("CREATE INDEX IF NOT EXISTS documents_doc_type_id_idx ON documents(doc_type_id)");
  await client.execute(`
    UPDATE documents
    SET doc_type_id = (SELECT id FROM doc_types WHERE doc_types.name = documents.doc_type)
    WHERE doc_type_id IS NULL AND doc_type IS NOT NULL
      AND EXISTS (SELECT 1 FROM doc_types WHERE doc_types.name = documents.doc_type)
  `);
  await client.execute(`
    INSERT OR IGNORE INTO ocr_jobs(document_id, storage_key, status, attempts, created_at, updated_at)
    SELECT id, storage_key, CASE WHEN ocr_processed = -1 THEN 'failed' ELSE 'pending' END,
      0, created_at, updated_at FROM documents WHERE ocr_processed IN (0, -1)
  `);
}

export async function ensureSchema(): Promise<void> {
  await dbReady;

  const currentSchemaVersion = await getSchemaUserVersion();
  if (currentSchemaVersion > LATEST_SCHEMA_VERSION) {
    throw new Error(
      `قاعدة البيانات تستخدم إصدار مخطط أحدث (${currentSchemaVersion}) من المدعوم (${LATEST_SCHEMA_VERSION}). ` +
        "لم تُجرَ أي كتابة؛ استخدم نسخة أحدث من التطبيق أو استعد نسخة البيانات المناسبة دون تشغيل إصدار قديم عليها.",
    );
  }

  const existingTables = (await db.all(
    sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`,
  )) as Array<{ name: string }>;
  const hasExistingData = existingTables.some((t) => t.name === "users" || t.name === "documents");
  const recordedApp = await readRecordedAppVersion();
  const isVersionUpgrade =
    hasExistingData &&
    ((recordedApp !== null && compareSemver(APP_VERSION, recordedApp.version) > 0) ||
      currentSchemaVersion < LATEST_SCHEMA_VERSION);

  if (hasExistingData) await verifyDatabaseIntegrity({ enforceForeignKeys: false });

  let snapshotPath: string | null = null;
  if (isVersionUpgrade) {
    snapshotPath = await createPreUpgradeSnapshot(recordedApp?.version ?? `schema-v${currentSchemaVersion}`);
    if (!snapshotPath) throw new Error("تعذر إنشاء نسخة ما قبل الترحيل؛ أُوقف الترحيل قبل أي كتابة");
  }

  // Foreign-key enforcement is a required connection setting, not a best-effort
  // preference. Verify it before BEGIN because SQLite cannot change it inside a
  // transaction.
  await client.execute("PRAGMA foreign_keys = ON");
  const foreignKeys = (await db.all(sql`PRAGMA foreign_keys`)) as Array<{ foreign_keys?: number }>;
  if (Number(foreignKeys[0]?.foreign_keys) !== 1) {
    throw new Error("تعذر فرض المفاتيح الأجنبية قبل ترحيل قاعدة البيانات");
  }

  let transactionOpen = false;
  try {
    // Every pending numbered migration and additive reconciliation shares one
    // write transaction. No earlier migration can commit if a later one fails.
    await client.execute("BEGIN IMMEDIATE");
    transactionOpen = true;
    for (const migration of MIGRATIONS) {
      if (migration.version <= currentSchemaVersion && hasExistingData) continue;
      await migration.up();
    }
    await reconcileAdditiveSchema();
    await client.execute(`PRAGMA user_version = ${LATEST_SCHEMA_VERSION}`);
    // Verify the migrated view before COMMIT so integrity/FK failures roll back.
    await verifyDatabaseIntegrity({ enforceForeignKeys: true });
    await client.execute("COMMIT");
    transactionOpen = false;
  } catch (err) {
    let rollbackFailure: unknown = null;
    if (transactionOpen) {
      try {
        await client.execute("ROLLBACK");
      } catch (rollbackErr) {
        rollbackFailure = rollbackErr;
      }
    }
    const reason = err instanceof Error ? err.message : String(err);
    const rollbackReason = rollbackFailure instanceof Error ? rollbackFailure.message : String(rollbackFailure ?? "");
    throw new Error(
      `فشل تهيئة أو ترحيل قاعدة البيانات: ${reason}. ` +
        (transactionOpen
          ? rollbackFailure
            ? `تعذر التراجع عن المعاملة أيضاً: ${rollbackReason}`
            : "تم التراجع عن معاملة الترحيل؛ لم تُستعد أي ملفات فوق اتصال مفتوح."
          : "لم تبدأ معاملة الترحيل."),
      { cause: err },
    );
  }

  await applyConnectionPragmas();
  if (
    !recordedApp ||
    recordedApp.version !== APP_VERSION ||
    recordedApp.schemaVersion !== LATEST_SCHEMA_VERSION
  ) {
    await writeRecordedAppVersion({
      version: APP_VERSION,
      schemaVersion: LATEST_SCHEMA_VERSION,
      updatedAt: new Date().toISOString(),
      lastSnapshot: snapshotPath ? snapshotPath.split(/[\\/]/).pop() ?? null : recordedApp?.lastSnapshot ?? null,
    });
  }
}

/** The historical shared value is used only to identify accounts to rotate. */
const LEGACY_SHARED_DEFAULT = "12345678";

/**
 * Rotate every legacy NULL-password account and every account still forced
 * through the published-default flow. Completed non-default hashes and admin-
 * assigned non-default temporary hashes are never touched. Plaintexts go only
 * to the owner-only hand-off file; no credential value is logged.
 */
async function backfillPasswords(): Promise<void> {
  const rows = (await db.all(
    sql`SELECT id, username, password_hash, must_change_password FROM users ORDER BY id ASC`,
  )) as Array<{
    id: number;
    username: string;
    passwordHash?: string | null;
    password_hash?: string | null;
    mustChangePassword?: number;
    must_change_password?: number;
  }>;
  const createdAt = new Date().toISOString();
  const rotations: Array<{ id: number; credential: BootstrapCredential; passwordHash: string }> = [];
  for (const row of rows) {
    const storedHash = row.password_hash ?? row.passwordHash ?? null;
    const forced = Number(row.must_change_password ?? row.mustChangePassword ?? 0) === 1;
    if (storedHash && !(forced && verifyPassword(LEGACY_SHARED_DEFAULT, storedHash))) continue;
    const password = generateOneTimePassword();
    rotations.push({
      id: row.id,
      credential: { userId: row.id, username: row.username, password, createdAt },
      passwordHash: hashPassword(password),
    });
  }
  if (rotations.length === 0) return;

  // Write first: a filesystem failure cannot leave newly rotated hashes with no
  // owner-accessible plaintext. If the DB transaction fails, the just-written
  // entries are removed again and both failures are surfaced.
  await putBootstrapCredentials(rotations.map((rotation) => rotation.credential));
  try {
    await db.transaction(async (tx) => {
      for (const rotation of rotations) {
        await tx.run(sql`
          UPDATE users
          SET password_hash = ${rotation.passwordHash}, must_change_password = 1
          WHERE id = ${rotation.id}
        `);
      }
    });
  } catch (err) {
    try {
      await removeBootstrapCredentials(
        rotations.map((rotation) => ({ userId: rotation.id, username: rotation.credential.username })),
      );
    } catch (cleanupErr) {
      throw new Error(
        `فشل تحديث بيانات اعتماد الحسابات القديمة، وفشل أيضاً تنظيف ملف التهيئة: ${
          cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr)
        }`,
        { cause: err },
      );
    }
    throw err;
  }
}

async function doSeed(): Promise<void> {
  // The DDL and the migrations below rely on foreign-key enforcement, so the
  // connection must be configured before the first statement.
  await dbReady;
  await ensureSchema();
  await ensureStorage();

  // Backfill password hashes for users created before password auth existed.
  // `backfillPasswords` arms must_change_password on every account it touches,
  // so nobody keeps access through a seeded password.
  await backfillPasswords();

  const [countRes] = await db
    .select({ c: sql<number>`CAST(count(*) AS INTEGER)` })
    .from(users);
  const userCount = countRes?.c ?? 0;
  if (userCount > 0) return;

  // Demo documents and supporting lookup data are opt-in test/dev fixtures.
  // Production fresh installs receive only one department and one administrator.
  const demoDataEnabled =
    process.env.EDMS_SEED_DEMO_DATA === "true" && process.env.NODE_ENV !== "production";
  const generalDepartment = {
    name: "الإدارة العامة",
    code: "GEN",
    color: "#4f46e5",
    description: "الإدارة العليا والأمانة العامة",
  };
  const departmentSpecs = demoDataEnabled
    ? [
        generalDepartment,
        { name: "الشؤون المالية", code: "FIN", color: "#059669", description: "الميزانية والحسابات والمدفوعات" },
        { name: "الموارد البشرية", code: "HR", color: "#d97706", description: "شؤون الموظفين والتوظيف" },
        { name: "تقنية المعلومات", code: "IT", color: "#0ea5e9", description: "الأنظمة والبنية التحتية الرقمية" },
        { name: "الشؤون القانونية", code: "LEG", color: "#be123c", description: "الاستشارات والمراجعة القانونية" },
        { name: "العقود والمشتريات", code: "PROC", color: "#7c3aed", description: "المناقصات وإدارة العقود" },
      ]
    : [generalDepartment];

  const password = generateOneTimePassword();
  const credential: BootstrapCredential = {
    username: "admin",
    password,
    createdAt: new Date().toISOString(),
  };
  await putBootstrapCredentials([credential]);

  let deptIds: number[] = [];
  let adminId = 0;
  try {
    const bootstrap = await db.transaction(async (tx) => {
      const ids: number[] = [];
      for (const spec of departmentSpecs) {
        const [existing] = await tx
          .select({ id: departments.id })
          .from(departments)
          .where(eq(departments.code, spec.code))
          .limit(1);
        if (existing) {
          ids.push(existing.id);
        } else {
          const [inserted] = await tx.insert(departments).values(spec).returning({ id: departments.id });
          ids.push(inserted.id);
        }
      }
      const [admin] = await tx
        .insert(users)
        .values({
          name: "ZeidexSoft",
          username: credential.username,
          email: "z30432981@gmail.com",
          jobTitle: "المدير العام",
          role: "admin",
          departmentId: ids[0],
          avatarColor: "#4f46e5",
          passwordHash: hashPassword(password),
          mustChangePassword: 1,
          active: 1,
        })
        .returning({ id: users.id });
      return { ids, adminId: admin.id };
    });
    deptIds = bootstrap.ids;
    adminId = bootstrap.adminId;
  } catch (err) {
    try {
      await removeBootstrapCredentials([credential.username]);
    } catch (cleanupErr) {
      throw new Error(
        `فشل إنشاء حساب المدير وفشل تنظيف ملف التهيئة: ${
          cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr)
        }`,
        { cause: err },
      );
    }
    throw err;
  }

  // Attach the stable id after INSERT RETURNING. This second write replaces the
  // same username entry. If it fails, the original valid credential remains in
  // place and the error is explicit rather than deleting the owner's only copy.
  try {
    await putBootstrapCredentials([{ ...credential, userId: adminId }]);
  } catch (err) {
    throw new Error(
      `تم إنشاء حساب المدير لكن تعذر استكمال بيانات ملف التهيئة: ${
        err instanceof Error ? err.message : String(err)
      }`,
      { cause: err },
    );
  }

  if (!demoDataEnabled) return;

  const deptId = (i: number) => deptIds[i] ?? deptIds[0];
  const adminName = "ZeidexSoft";
  const uid = (_i: number) => adminId;

  // Folders
  await db.insert(folders).values([
    { name: "المراسلات الصادرة", departmentId: deptId(0) },
    { name: "المراسلات الواردة", departmentId: deptId(0) },
    { name: "القرارات الإدارية", departmentId: deptId(0) },
    { name: "الفواتير والمدفوعات", departmentId: deptId(1) },
    { name: "ملفات الموظفين", departmentId: deptId(2) },
    { name: "تقارير المشاريع", departmentId: deptId(3) },
    { name: "الوثائق القانونية", departmentId: deptId(4) },
    { name: "العقود", departmentId: deptId(5) },
    { name: "عقود الموردين", departmentId: deptId(5) },
    { name: "عقود التوظيف", departmentId: deptId(5) },
  ]);
  const folderRows = await db.select({ id: folders.id }).from(folders).orderBy(folders.id).limit(10);
  const fid = (i: number) => folderRows[i]?.id ?? folderRows[0]?.id ?? 1;

  // Tags
  await db.insert(tags).values([
    { name: "عاجل", color: "#dc2626" },
    { name: "سري", color: "#7c3aed" },
    { name: "موقّع", color: "#059669" },
    { name: "قيد المراجعة", color: "#d97706" },
    { name: "مؤرشف", color: "#0ea5e9" },
    { name: "نسخة طبق الأصل", color: "#64748b" },
  ]);
  const tagRows = await db.select({ id: tags.id }).from(tags).orderBy(tags.id).limit(6);
  const tid = (i: number) => tagRows[i]?.id ?? tagRows[0]?.id ?? 1;

  // Document types - insert then map name -> id for docTypeId lookups
  await db.insert(docTypes).values([
    { name: "قرار إداري", nameEn: "Administrative Decision", color: "#4f46e5", sortOrder: 1 },
    { name: "فاتورة", nameEn: "Invoice", color: "#059669", sortOrder: 2 },
    { name: "عقد", nameEn: "Contract", color: "#7c3aed", sortOrder: 3 },
    { name: "محضر اجتماع", nameEn: "Meeting Minutes", color: "#d97706", sortOrder: 4 },
    { name: "تقرير", nameEn: "Report", color: "#0ea5e9", sortOrder: 5 },
    { name: "مراسلة رسمية", nameEn: "Official Correspondence", color: "#dc2626", sortOrder: 6 },
    { name: "نموذج", nameEn: "Form", color: "#64748b", sortOrder: 7 },
    { name: "صورة ضوئية", nameEn: "Scan", color: "#0891b2", sortOrder: 8 },
  ]);
  const typeRows = await db.select({ id: docTypes.id, name: docTypes.name }).from(docTypes);
  const typeId = new Map(typeRows.map(r => [r.name, r.id]));

  const specs: DocSpec[] = [
    {
      title: "قرار بتعديل الهيكل التنظيمي",
      docNumber: "ق-٢٠٢٤/١٠٢",
      docType: "قرار إداري",
      status: "active",
      dept: 0,
      folder: 2,
      uploader: 0,
      daysAgo: 2,
      tags: [2, 0],
      kind: "memo",
      confidential: true,
      body: [
        "بناءً على الصلاحيات المخوّلة، تقرر إعادة هيكلة الإدارات الفنية وتوحيد مهام الأقسام التشغيلية لرفع الكفاءة المؤسسية.",
        "يسري هذا القرار اعتباراً من بداية السنة المالية القادمة، وعلى جميع الإدارات المعنية الالتزام بمضمونه.",
      ],
      ocr: "قرار تعديل الهيكل التنظيمي للإدارة العامة وإعادة هيكلة الإدارات الفنية وتوحيد مهام الأقسام التشغيلية لرفع الكفاءة المؤسسية. يسري القرار من بداية السنة المالية. سري ومعتمد من المدير العام خالد العمري.",
    },
    {
      title: "فاتورة خدمات استشارية - الربع الأول",
      docNumber: "ف-٢٠٢٤/٠٤٥١",
      docType: "فاتورة",
      status: "active",
      dept: 1,
      folder: 3,
      uploader: 1,
      daysAgo: 5,
      tags: [2],
      kind: "invoice",
      body: [
        "فاتورة مقدمة من شركة الحلول المتقدمة لتقنية المعلومات مقابل خدمات استشارية وترخيص برمجي وصيانة دورية.",
        "الإجمالي: ثلاثة وعشرون ألفاً وخمسمائة ريال شامل ضريبة القيمة المضافة.",
      ],
      ocr: "فاتورة خدمات استشارية شركة الحلول المتقدمة ترخيص برمجي صيانة دورية الإجمالي 23500 ريال ضريبة القيمة المضافة معتمدة من الشؤون المالية سارة المالكي.",
    },
    {
      title: "عقد توريد أجهزة حاسب آلي",
      docNumber: "ع-٢٠٢٤/٠٠٧٨",
      docType: "عقد",
      status: "active",
      dept: 5,
      folder: 8,
      uploader: 0,
      daysAgo: 12,
      tags: [2],
      kind: "contract",
      body: [
        "اتفاقية توريد مئة وخمسين جهاز حاسب آلي محمول مع الضمان والصيانة لمدة ثلاث سنوات وتسليم على ثلاث دفعات.",
        "القيمة الإجمالية أربعمائة وخمسون ألف ريال، ويُلغى العقد عند الإخلال بالشروط بعد إنذار خطي.",
      ],
      ocr: "عقد توريد أجهزة حاسب آلي مئة وخمسون جهازا محمولا ضمان ثلاث سنوات تسليم ثلاث دفعات القيمة 450000 ريال إلغاء عند الإخلال بشروط التسليم موقّع من الطرفين.",
    },
    {
      title: "محضر اجتماع اللجنة التوجيهية",
      docNumber: "م-٢٠٢٤/٠١١",
      docType: "محضر اجتماع",
      status: "active",
      dept: 0,
      folder: 0,
      uploader: 5,
      daysAgo: 7,
      tags: [3],
      kind: "memo",
      body: [
        "عقدت اللجنة التوجيهية اجتماعها الدوري بحضور جميع الأعضاء، ونوقشت خطة التحول الرقمي وميزانية الربع القادم.",
        "تم الاتفاق على اعتماد منصة الأرشفة الإلكترونية الجديدة وربطها بنظام الموارد البشرية خلال ستين يوماً.",
      ],
      ocr: "محضر اجتماع اللجنة التوجيهية حضور كامل الأعضاء مناقشة خطة التحول الرقمي وميزانية الربع اعتماد منصة الأرشفة الإلكترونية وربطها بنظام الموارد البشرية خلال ستين يوما.",
    },
    {
      title: "تقرير حالة مشروع الأرشفة الإلكترونية",
      docNumber: "ت-٢٠٢٤/٠٠٣٤",
      docType: "تقرير",
      status: "pending_review",
      dept: 3,
      folder: 5,
      uploader: 2,
      daysAgo: 9,
      tags: [3],
      kind: "report",
      body: [
        "يستعرض التقرير نسبة الإنجاز في مشروع الأرشفة الإلكترونية والتي بلغت 72 بالمئة مع رقمنة أكثر من خمسة وأربعين ألف وثيقة.",
        "التوصية: تعزيز فريق الفهرسة واعتماد محرك البحث المتكامل مع نظام التحقق من الصلاحيات قبل الإطلاق التجريبي.",
      ],
      ocr: "تقرير مشروع الأرشفة الإلكترونية نسبة الإنجاز 72 بالمئة رقمنة خمسة وأربعين ألف وثيقة توصية تعزيز فريق الفهرسة اعتماد محرك البحث والتحقق من الصلاحيات قبل الإطلاق التجريبي.",
    },
    {
      title: "خطاب تعميم سياسة الحوكمة الرقمية",
      docNumber: "خ-٢٠٢٤/٢٣٠",
      docType: "مراسلة رسمية",
      status: "active",
      dept: 0,
      folder: 0,
      uploader: 5,
      daysAgo: 15,
      tags: [0],
      kind: "letter",
      body: [
        "يهدف هذا التعميم إلى تطبيق سياسة الحوكمة الرقمية وحماية البيانات وضبط الصلاحيات على جميع الأنظمة الإلكترونية.",
        "يُرجى من جميع الإدارات حصر المستخدمين وتحديث صلاحيات الوصول وفق مبدأ الحد الأدنى من الامتيازات.",
      ],
      ocr: "تعميم سياسة الحوكمة الرقمية حماية البيانات ضبط الصلاحيات حصر المستخدمين تحديث صلاحيات الوصول مبدأ الحد الأدنى من الامتيازات عاجل.",
    },
    {
      title: "طلب توظيف مهندس أنظمة",
      docNumber: "ت-٢٠٢٤/١١٨",
      docType: "نموذج",
      status: "pending_review",
      dept: 2,
      folder: 4,
      uploader: 3,
      daysAgo: 18,
      tags: [3],
      kind: "memo",
      body: [
        "طلب اعتماد شاغر وظيفي لمهندس أنظمة سحابية ضمن فريق تقنية المعلومات بدرجة سادسة.",
        "المؤهلات المطلوبة: خبرة خمس سنوات في البنية السحابية وأمن المعلومات وشهادات معتمدة.",
      ],
      ocr: "طلب توظيف مهندس أنظمة سحابية فريق تقنية المعلومات درجة سادسة خبرة خمس سنوات البنية السحابية أمن المعلومات شهادات معتمدة قيد المراجعة.",
    },
    {
      title: "مذكرة قانونية بشأن تجديد العقود",
      docNumber: "ق-٢٠٢٤/٠٥٦",
      docType: "مراسلة رسمية",
      status: "active",
      confidential: true,
      dept: 4,
      folder: 6,
      uploader: 4,
      daysAgo: 21,
      tags: [1, 2],
      kind: "letter",
      body: [
        "بعد الاطلاع على عقود الموردين المنتهية خلال الستين يوماً القادمة، نوصي بمراجعة شروط التجديد والتزامات الأطراف.",
        "يرجى عدم تجديد أي عقد قبل مراجعة الإدارة القانونية والتأكد من سريان التأمين والضمانات.",
      ],
      ocr: "مذكرة قانونية تجديد العقود الموردين المنتهية ستون يوما مراجعة شروط التجديد والتزامات الأطراف عدم التجديد قبل مراجعة الإدارة القانونية سري التأمين والضمانات.",
    },
    {
      title: "تقرير الأداء المالي للنصف الأول",
      docNumber: "ت-٢٠٢٤/٠٠٧",
      docType: "تقرير",
      status: "active",
      dept: 1,
      folder: 3,
      uploader: 1,
      daysAgo: 30,
      tags: [4],
      kind: "report",
      body: [
        "بلغت المصروفات التشغيلية في النصف الأول من العام 58% من الميزانية المعتمدة مع انضباط ملحوظ في الصرف.",
        "الإيرادات المحققة تجاوزت المستهدف بنسبة 12% بفضل تطوير خدمات التحصيل الإلكتروني.",
      ],
      ocr: "تقرير الأداء المالي النصف الأول المصروفات التشغيلية 58 بالمئة من الميزانية انضباط في الصرف الإيرادات تجاوزت المستهدف 12 بالمئة التحصيل الإلكتروني.",
      asPdf: true,
    },
    {
      title: "محاضر تسليم ومقالة مخازن",
      docNumber: "ع-٢٠٢٣/٠٢٢٠",
      docType: "عقد",
      status: "archived",
      dept: 5,
      folder: 9,
      uploader: 0,
      daysAgo: 120,
      tags: [4, 5],
      kind: "contract",
      body: [
        "وثيقة أرشيفية لتسليم مخازن المعدات القديمة وإخلاء طرف بعد انتهاء عقد الصيانة السنوي للعام الماضي.",
        "تم إيداع المستند في الأرشيف المركزي ضمن سجلات العقود المنتهية لغايات المراجعة وال audit.",
      ],
      ocr: "محاضر تسليم ومقالة مخازن المعدات القديمة إخلاء طرف انتهاء عقد الصيانة السنوي أرشيف مركزي سجلات العقود المنتهية مراجعة تدقيق مؤرشف نسخة طبق الأصل.",
      asPdf: true,
    },
    {
      title: "صورة ضوئية لبطاقة منشأة",
      docNumber: "ص-٢٠٢٤/٠٠٩",
      docType: "صورة ضوئية",
      status: "active",
      dept: 0,
      folder: 1,
      uploader: 5,
      daysAgo: 40,
      tags: [5],
      kind: "memo",
      body: [
        "نسخة ممسوحة ضوئياً من وثيقة رسمية مرفقة مع ملف المنشأة لأغراض المطابقة والتحقق.",
        "تمت معالجة الصورة عبر محرك OCR واستخراج نصها وفهرسته في محرك البحث.",
      ],
      ocr: "نسخة ممسوحة ضوئيا وثيقة رسمية مرفقة ملف المنشأة مطابقة وتحقق معالجة OCR استخراج النص فهرسة محرك البحث نسخة طبق الأصل.",
    },
    {
      title: "خطاب شكر وتقدير",
      docNumber: "خ-٢٠٢٤/٣٠١",
      docType: "مراسلة رسمية",
      status: "active",
      dept: 0,
      folder: 0,
      uploader: 0,
      daysAgo: 3,
      tags: [2],
      kind: "letter",
      body: [
        "يتقدم المدير العام بخالص الشكر والتقدير للفريق المنفذ لمشروع الأرشفة الإلكترونية على جهوده المتميزة.",
        "نسأل الله لكم دوام التوفيق والنجاح في المهام القادمة.",
      ],
      ocr: "خطاب شكر وتقدير المدير العام الفريق المنفذ مشروع الأرشفة الإلكترونية جهود متميزة توفيق ونجاح.",
    },
  ];

  const deptByIdx = (i: number) => deptIds[i] ?? deptIds[0];

  for (const s of specs) {
    let buf: Buffer;
    let mime: string;
    let ext: string;
    let thumb: string | null;
    if (s.asPdf) {
      buf = buildPdf(s.title, s.body);
      mime = "application/pdf";
      ext = "pdf";
      thumb = null;
    } else {
      const svg = makeScanSvg({
        title: s.title,
        docNumber: s.docNumber,
        department: ["الإدارة العامة", "الشؤون المالية", "الموارد البشرية", "تقنية المعلومات", "الشؤون القانونية", "العقود والمشتريات"][s.dept],
        kind: s.kind,
        body: s.body,
      });
      buf = Buffer.from(svg, "utf-8");
      mime = "image/svg+xml";
      ext = "svg";
      thumb = null; // svg key reused as thumbnail via file route
    }
    const key = genKey(ext);
    try {
      await writeKey(key, buf);
    } catch (e) {
      console.error("[seed] writeKey failed:", e);
      continue;
    }
    const created = new Date(Date.now() - s.daysAgo * 86400000);
    const [doc] = await db
      .insert(documents)
      .values({
        title: s.title,
        description: s.body[0],
        docNumber: s.docNumber,
        docType: s.docType,
        docTypeId: typeId.get(s.docType) ?? null,
        status: s.status,
        confidential: s.confidential ? 1 : 0,
        storageKey: key,
        thumbKey: thumb ?? (mime === "image/svg+xml" ? key : null),
        originalName: `${s.docNumber} - ${s.title}.${ext}`,
        fileName: key.split("/").pop()!,
        mimeType: mime,
        fileExt: ext,
        fileSize: buf.length,
        pageCount: 1,
        contentText: s.ocr,
        ocrProcessed: 1,
        departmentId: deptByIdx(s.dept),
        folderId: fid(s.folder),
        version: 1,
        docDate: created.toISOString().slice(0, 10),
        uploadedById: uid(s.uploader),
        createdAt: created.toISOString(),
        updatedAt: created.toISOString(),
      })
      .returning({ id: documents.id });

    const docId = doc?.id ?? 0;
    if (docId) {
      await db.insert(documentVersions).values({
        documentId: docId,
        version: 1,
        storageKey: key,
        originalName: `${s.docNumber} - ${s.title}.${ext}`,
        fileSize: buf.length,
        note: "النسخة الأصلية المودعة",
        uploadedById: uid(s.uploader),
        createdAt: created.toISOString(),
      });
      for (const t of s.tags) {
        try {
          await db.insert(documentTags).values({ documentId: docId, tagId: tid(t) });
        } catch (e) {
          /* ignore duplicate */
          console.error("[seed] tag insert failed:", e);
        }
      }
      await logAuditSafe({
        userId: uid(s.uploader),
        userName: adminName,
        action: "document.upload",
        entityType: "document",
        entityId: docId,
        details: `إيداع المستند: ${s.title}`,
        when: created,
      });
    }
  }

  // Approval requests
  try {
    const pendingDocs = await db
      .select({ id: documents.id, title: documents.title, uploadedById: documents.uploadedById })
      .from(documents)
      .limit(8);
    const allApprovers = await db
      .select({ id: users.id, role: users.role })
      .from(users)
      .where(sql`role != 'staff'`)
      .limit(4);
    if (pendingDocs.length > 1 && allApprovers.length > 0) {
      const today = new Date();
      const approvalSeeds = [
        { docIdx: 0, approverIdx: 0, status: "approved" as const, comment: "نرجو مراجعة قرار التعديل", responseNote: "تمت الموافقة بعد المراجعة", daysAgo: 1 },
        { docIdx: 1, approverIdx: 0, status: "pending" as const, comment: "الموافقة على صرف الفاتورة", daysAgo: 0 },
        { docIdx: 2, approverIdx: 1, status: "rejected" as const, comment: "طلب الموافقة على العقد", responseNote: "نقص في بنود الضمان، يُرجى التعديل", daysAgo: 3 },
        { docIdx: 3, approverIdx: 0, status: "pending" as const, comment: "اعتماد محضر الاجتماع", daysAgo: 0 },
      ];
      for (const a of approvalSeeds) {
        const doc = pendingDocs[a.docIdx];
        const app = allApprovers[a.approverIdx % allApprovers.length];
        if (!doc || !app) continue;
        const respondedAt = a.status !== "pending" ? new Date(today.getTime() - a.daysAgo * 86400000).toISOString() : null;
        await db.insert(approvalRequests).values({
          documentId: doc.id,
          requestedById: doc.uploadedById,
          assignedToId: app.id,
          status: a.status,
          comment: a.comment,
          responseNote: a.responseNote ?? null,
          respondedAt: respondedAt,
          createdAt: new Date(today.getTime() - (a.daysAgo + 1) * 86400000).toISOString(),
          updatedAt: new Date(today.getTime() - a.daysAgo * 86400000).toISOString(),
        });
      }
      // extra audit log for approvals
      await logAuditSafe({
        action: "approval.submit",
        details: "إرسال طلبات موافقة آلية للبيانات التجريبية",
        when: new Date(),
      });
    }
  } catch (e) {
    /* approval seeds optional */
    console.error("[seed] approval seeds failed:", e);
  }

  // A few extra activity entries to enrich the timeline
  const extra: Array<[string, string, number]> = [
    ["auth.login", "تسجيل الدخول إلى النظام", 8],
    ["document.search", 'بحث عن كلمة "عقد توريد"', 6],
    ["document.view", "عرض مستند: فاتورة خدمات استشارية", 5],
    ["document.download", "تنزيل: محضر اجتماع اللجنة التوجيهية", 4],
    ["auth.login", "تسجيل الدخول إلى النظام", 1],
  ];
  for (const [action, details, d] of extra) {
    await logAuditSafe({
      action,
      details,
      when: new Date(Date.now() - d * 3600000),
    });
  }
}

async function logAuditSafe(entry: {
  userId?: number;
  userName?: string;
  action: string;
  entityType?: string;
  entityId?: number;
  details?: string;
  when: Date;
}): Promise<void> {
  try {
    await db.insert(auditLogs).values({
      userId: entry.userId ?? null,
      userName: entry.userName ?? null,
      action: entry.action,
      entityType: entry.entityType ?? null,
      entityId: entry.entityId ?? null,
      details: entry.details ?? null,
      createdAt: entry.when.toISOString(),
    });
  } catch (e) {
    console.error("[seed] logAuditSafe failed:", e);
  }
}

export function ensureSeeded(): Promise<void> {
  if (!running) {
    running = doSeed().catch((e) => {
      console.error("[seed] failed:", e);
      running = null;
      throw e;
    });
  }
  return running;
}
