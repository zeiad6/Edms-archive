import crypto from "node:crypto";
import fs, { type FileHandle } from "node:fs/promises";
import path from "node:path";
import { resolveDataPaths } from "@/lib/upgrade-engine";

/**
 * Local owner-only hand-off contract shared with the Electron shell.
 *
 * File: `<resolved data dir>/bootstrap-credentials.json`
 * Format (UTF-8 JSON, followed by a newline):
 *   {
 *     "version": 1,
 *     "credentials": [
 *       { "userId": 1, "username": "admin", "password": "<one-time secret>", "createdAt": "<ISO-8601>" }
 *     ]
 *   }
 *
 * Electron may display this file locally to the device owner. It must never be
 * returned by an HTTP route, copied into logs/backups, or exposed to renderer
 * JavaScript. `userId` is optional only for compatibility with the first v1
 * hand-off files. Entries are merged by case-insensitive username and consumed
 * by stable user id (or username as a fallback) after the forced change. The
 * file is deleted when its last entry is consumed.
 */
export const BOOTSTRAP_CREDENTIALS_FILENAME = "bootstrap-credentials.json" as const;

export interface BootstrapCredential {
  userId?: number;
  username: string;
  password: string;
  createdAt: string;
}

export type BootstrapCredentialIdentity = string | { userId?: number; username?: string };

interface BootstrapCredentialFile {
  version: 1;
  credentials: BootstrapCredential[];
}

let mutationQueue: Promise<void> = Promise.resolve();

export function bootstrapCredentialsPath(): string {
  return path.join(resolveDataPaths().dataDir, BOOTSTRAP_CREDENTIALS_FILENAME);
}

function usernameKey(username: string): string {
  return username.trim().toLowerCase();
}

async function readFileEntries(): Promise<BootstrapCredential[]> {
  const file = bootstrapCredentialsPath();
  let raw: string;
  try {
    raw = await fs.readFile(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error(`تعذر قراءة ملف بيانات تهيئة الحسابات: ${file}`, { cause: err });
  }

  try {
    const parsed = JSON.parse(raw) as Partial<BootstrapCredentialFile>;
    const entries = parsed.credentials;
    if (parsed.version !== 1 || !Array.isArray(entries)) {
      throw new Error("unsupported bootstrap credential format");
    }
    for (const entry of entries) {
      if (
        !entry ||
        (entry.userId !== undefined && (!Number.isInteger(entry.userId) || entry.userId <= 0)) ||
        typeof entry.username !== "string" ||
        !usernameKey(entry.username) ||
        typeof entry.password !== "string" ||
        !entry.password ||
        typeof entry.createdAt !== "string" ||
        !Number.isFinite(Date.parse(entry.createdAt))
      ) {
        throw new Error("invalid bootstrap credential entry");
      }
    }
    return entries;
  } catch (err) {
    // Never overwrite a malformed credential file: doing so could hide the
    // only activation secret for an account and silently lock out its owner.
    throw new Error(`ملف بيانات تهيئة الحسابات تالف أو غير مدعوم: ${file}`, { cause: err });
  }
}

async function writeFileEntries(entries: BootstrapCredential[]): Promise<void> {
  const { dataDir } = resolveDataPaths();
  const file = bootstrapCredentialsPath();
  if (entries.length === 0) {
    try {
      await fs.unlink(file);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        throw new Error(`تعذر حذف ملف بيانات تهيئة الحسابات: ${file}`, { cause: err });
      }
    }
    return;
  }

  await fs.mkdir(dataDir, { recursive: true, mode: 0o700 });
  const temporary = path.join(
    dataDir,
    `.${BOOTSTRAP_CREDENTIALS_FILENAME}.${process.pid}.${crypto.randomBytes(8).toString("hex")}.tmp`,
  );
  const payload: BootstrapCredentialFile = { version: 1, credentials: entries };
  let handle: FileHandle | null = null;
  try {
    handle = await fs.open(temporary, "wx", 0o600);
    await handle.writeFile(`${JSON.stringify(payload, null, 2)}\n`, "utf8");
    await handle.sync();
    await handle.close();
    handle = null;
    await fs.rename(temporary, file);
    // The mode is applied both at exclusive creation and after rename so an
    // existing file with broader permissions cannot remain broadly readable.
    await fs.chmod(file, 0o600);
  } catch (err) {
    throw new Error(`تعذر حفظ ملف بيانات تهيئة الحسابات بصلاحيات المالك فقط: ${file}`, { cause: err });
  } finally {
    if (handle) await handle.close().catch(() => {});
    await fs.rm(temporary, { force: true }).catch(() => {});
  }
}

/** Serialize read/modify/write cycles inside the single supported Node process. */
function mutate<T>(operation: () => Promise<T>): Promise<T> {
  const result = mutationQueue.then(operation, operation);
  mutationQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

/** Add or replace activation entries without logging or returning their secrets. */
export async function putBootstrapCredentials(entries: BootstrapCredential[]): Promise<void> {
  if (entries.length === 0) return;
  return mutate(async () => {
    const merged = new Map<string, BootstrapCredential>();
    for (const entry of await readFileEntries()) merged.set(usernameKey(entry.username), entry);
    for (const entry of entries) {
      if (
        !usernameKey(entry.username) ||
        !entry.password ||
        !Number.isFinite(Date.parse(entry.createdAt)) ||
        (entry.userId !== undefined && (!Number.isInteger(entry.userId) || entry.userId <= 0))
      ) {
        throw new Error("بيانات تهيئة حساب غير صالحة");
      }
      merged.set(usernameKey(entry.username), entry);
    }
    await writeFileEntries(Array.from(merged.values()));
  });
}

/**
 * Consume entries after successful password changes. Filesystem and parse
 * errors deliberately propagate: callers must not report a fully successful
 * security migration while plaintext activation entries remain on disk.
 */
export async function removeBootstrapCredentials(
  identities: BootstrapCredentialIdentity[],
): Promise<void> {
  const userIds = new Set(
    identities
      .map((identity) => (typeof identity === "string" ? undefined : identity.userId))
      .filter((id): id is number => Number.isInteger(id) && (id ?? 0) > 0),
  );
  const usernames = new Set(
    identities
      .map((identity) => (typeof identity === "string" ? identity : identity.username ?? ""))
      .map(usernameKey)
      .filter(Boolean),
  );
  if (userIds.size === 0 && usernames.size === 0) return;
  return mutate(async () => {
    const existing = await readFileEntries();
    const remaining = existing.filter(
      (entry) =>
        !(entry.userId !== undefined && userIds.has(entry.userId)) &&
        !usernames.has(usernameKey(entry.username)),
    );
    if (remaining.length !== existing.length) await writeFileEntries(remaining);
  });
}

export async function removeBootstrapCredential(identity: BootstrapCredentialIdentity): Promise<void> {
  return removeBootstrapCredentials([identity]);
}
