import { drizzle } from "drizzle-orm/libsql";
import { createClient } from "@libsql/client";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { resolveDatabaseFilePath, resolveDatabaseUrl } from "@/lib/runtime-paths";
import * as schema from "./schema";

export const databaseUrl = resolveDatabaseUrl();

if (databaseUrl.startsWith("file:") && !databaseUrl.startsWith("file::memory:")) {
  mkdirSync(path.dirname(resolveDatabaseFilePath(databaseUrl)), { recursive: true });
}

export const client = createClient({
  url: databaseUrl,
});

// How long a write waits for another process holding the SQLite lock (a
// backup/restore, an external sqlite3 shell) before failing with SQLITE_BUSY.
const BUSY_TIMEOUT_MS = 5000;

/**
 * Settings SQLite does not store in the database file belong on every shared
 * connection, before seeding or transactions. journal_mode is persisted but is
 * re-issued so an older restored database enters WAL mode before its first write.
 */
const CONNECTION_PRAGMAS = [
  "PRAGMA journal_mode = WAL;",
  "PRAGMA foreign_keys = ON;",
  `PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS};`,
  "PRAGMA synchronous = NORMAL;",
] as const;

function firstValue(row: unknown): unknown {
  if (!row || typeof row !== "object") return undefined;
  return Object.values(row)[0];
}

async function verifyConnectionPragmas(): Promise<void> {
  const [journal, foreignKeys, busyTimeout, synchronous] = await Promise.all([
    client.execute("PRAGMA journal_mode"),
    client.execute("PRAGMA foreign_keys"),
    client.execute("PRAGMA busy_timeout"),
    client.execute("PRAGMA synchronous"),
  ]);
  const actual = {
    journalMode: String(firstValue(journal.rows[0]) ?? "").toLowerCase(),
    foreignKeys: Number(firstValue(foreignKeys.rows[0])),
    busyTimeout: Number(firstValue(busyTimeout.rows[0])),
    synchronous: Number(firstValue(synchronous.rows[0])),
  };
  if (
    actual.journalMode !== "wal" ||
    actual.foreignKeys !== 1 ||
    actual.busyTimeout !== BUSY_TIMEOUT_MS ||
    actual.synchronous !== 1
  ) {
    throw new Error(`Required SQLite connection invariants are not active: ${JSON.stringify(actual)}`);
  }
}

/**
 * Apply and verify required settings. Any failure rejects dbReady: running with
 * foreign keys disabled or a zero busy timeout is not a supported degraded mode.
 */
export async function applyConnectionPragmas(): Promise<void> {
  try {
    for (const pragma of CONNECTION_PRAGMAS) {
      await client.execute(pragma);
    }
    await verifyConnectionPragmas();
  } catch (error) {
    throw new Error(
      `Unable to configure required SQLite PRAGMAs: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}

/** Boot seeding, maintenance jobs and tests must await this before DB work. */
export const dbReady: Promise<void> = applyConnectionPragmas();

export const db = drizzle(client, { schema });
