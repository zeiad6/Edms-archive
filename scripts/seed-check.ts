import { db, client, databaseUrl } from "../src/db/index.ts";
import { sql } from "drizzle-orm";
import { ensureSeeded } from "../src/lib/seed.ts";
import { resolve, relative, isAbsolute } from "node:path";
import { tmpdir } from "node:os";
import { rmSync } from "node:fs";

const checkedDbFile = databaseUrl.startsWith("file:") ? resolve(databaseUrl.slice("file:".length)) : null;

interface CountRow {
  departments: number;
  users: number;
  documents: number;
  folders: number;
  tags: number;
  docTypes: number;
  templates: number;
  sessions: number;
  ocrJobs: number;
  ftsRows: number;
}

async function counts(): Promise<CountRow> {
  const rows = await db.all<CountRow>(sql`SELECT
    (SELECT COUNT(*) FROM departments) AS departments,
    (SELECT COUNT(*) FROM users) AS users,
    (SELECT COUNT(*) FROM documents) AS documents,
    (SELECT COUNT(*) FROM folders) AS folders,
    (SELECT COUNT(*) FROM tags) AS tags,
    (SELECT COUNT(*) FROM doc_types) AS docTypes,
    (SELECT COUNT(*) FROM document_templates) AS templates,
    (SELECT COUNT(*) FROM sessions) AS sessions,
    (SELECT COUNT(*) FROM ocr_jobs) AS ocrJobs,
    (SELECT COUNT(*) FROM documents_fts) AS ftsRows`);
  const row = rows[0];
  if (!row) throw new Error("Seed invariant query returned no row");
  return row;
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function main() {
  assert(process.env.EDMS_SEED_CHECK === "1", "Refusing seed check without EDMS_SEED_CHECK=1");
  assert(databaseUrl.startsWith("file:"), "Seed check requires a local file DATABASE_URL");
  const dbFile = checkedDbFile!;
  const tempRoot = resolve(process.env.RUNNER_TEMP || tmpdir());
  const rel = relative(tempRoot, dbFile);
  assert(rel && !rel.startsWith("..") && !isAbsolute(rel), "Seed check database must be inside the runner temp directory");

  await ensureSeeded();
  const first = await counts();
  assert(first.users === 1, `Fresh bootstrap must create exactly one user, found ${first.users}`);
  assert(first.documents === 0, `Production bootstrap must not inject demo documents, found ${first.documents}`);
  const admin = await db.all<{ passwordHash: string | null; mustChangePassword: number; role: string }>(sql`
    SELECT password_hash AS passwordHash, must_change_password AS mustChangePassword, role
    FROM users WHERE username = 'admin' LIMIT 1`);
  assert(admin.length === 1, "Fresh bootstrap must create exactly one admin username");
  assert(admin[0]?.passwordHash, "Bootstrap admin has no one-time password hash");
  assert(admin[0]?.mustChangePassword === 1, "Bootstrap admin must be forced to choose a personal password");
  assert(admin[0]?.role === "admin", "Bootstrap user is not an administrator");
  const originalHash = admin[0].passwordHash;

  await ensureSeeded();
  const second = await counts();
  assert(JSON.stringify(second) === JSON.stringify(first), "Second boot changed seeded table counts");
  const repeatedHash = await db.all<{ passwordHash: string | null }>(sql`SELECT password_hash AS passwordHash FROM users WHERE username = 'admin'`);
  assert(repeatedHash[0]?.passwordHash === originalHash, "Second boot regenerated the administrator password");

  const integrity = await db.all<{ integrity_check: string }>(sql`PRAGMA integrity_check`);
  assert(integrity.length === 1 && integrity[0]?.integrity_check.toLowerCase() === "ok", "SQLite integrity_check failed");
  const foreignKeys = await db.all(sql`PRAGMA foreign_key_check`);
  assert(foreignKeys.length === 0, `SQLite foreign_key_check found ${foreignKeys.length} violations`);
  const fkEnabled = await db.all<{ foreign_keys: number }>(sql`PRAGMA foreign_keys`);
  assert(fkEnabled[0]?.foreign_keys === 1, "Foreign-key enforcement is not enabled");

  console.log(JSON.stringify({ ok: true, counts: second, integrity: "ok", foreignKeyViolations: 0, repeatedBoot: "unchanged" }));

}

main()
  .catch((error) => {
    console.error("Seed invariant check failed:", error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => {
    try {
      client.close();
    } catch {
      // An early validation failure can leave the client already closed; retain
      // the original invariant failure rather than replacing it with cleanup noise.
    }
    if (process.env.EDMS_SEED_CHECK_CLEANUP === "1" && checkedDbFile) {
      for (const suffix of ["", "-wal", "-shm"]) rmSync(`${checkedDbFile}${suffix}`, { force: true });
    }
  });
