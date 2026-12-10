// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createClient } from "@libsql/client";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const request = vi.hoisted(() => {
  const jar = new Map<string, string>();
  const cookieStore = {
    get(name: string) {
      const value = jar.get(name);
      return value === undefined ? undefined : { name, value };
    },
    set(name: string, value: string, options?: { maxAge?: number }) {
      if (options?.maxAge === 0) jar.delete(name);
      else jar.set(name, value);
    },
  };
  return { jar, cookieStore };
});

vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => request.cookieStore,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  },
}));

let root: string;
let activeClient: ReturnType<typeof createClient> | null = null;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "edms-auth-lifecycle-"));
  request.jar.clear();
  vi.stubEnv("DATABASE_URL", `file:${path.join(root, "edms.db").replace(/\\/g, "/")}`);
  vi.stubEnv("EDMS_DATA_DIR", root);
  vi.stubEnv("EDMS_STORAGE_DIR", path.join(root, "storage"));
  vi.stubEnv("AUTH_SECRET", "auth-lifecycle-secret-0123456789-0123456789");
  vi.stubEnv("EDMS_LOOPBACK_TOKEN", "");
  vi.stubEnv("EDMS_SEED_DEMO_DATA", "false");
});

afterEach(() => {
  activeClient?.close();
  activeClient = null;
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  rmSync(root, { recursive: true, force: true });
});

/** Open a fresh module graph, exactly as a new application process would. */
async function boot() {
  activeClient?.close();
  activeClient = null;
  vi.resetModules();
  const [{ ensureSeeded }, database, schema] = await Promise.all([
    import("@/lib/seed"),
    import("@/db"),
    import("@/db/schema"),
  ]);
  activeClient = database.client;
  await ensureSeeded();
  return { ...database, schema };
}

function form(entries: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [key, value] of Object.entries(entries)) fd.set(key, value);
  return fd;
}

describe("fresh bootstrap and forced credential consumption", () => {
  it("creates only the essential records, rejects next=current, consumes the credential and revokes logout", async () => {
    // Even an explicit demo flag must not enable fixtures in production.
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("EDMS_SEED_DEMO_DATA", "true");
    const { db, schema } = await boot();
    const { users, departments, documents, sessions } = schema;

    expect(await db.select().from(users)).toHaveLength(1);
    expect(await db.select().from(departments)).toHaveLength(1);
    expect(await db.select().from(documents)).toHaveLength(0);
    const [admin] = await db.select().from(users);
    expect(admin).toMatchObject({ username: "admin", role: "admin", active: 1, mustChangePassword: 1 });

    const { bootstrapCredentialsPath } = await import("@/lib/bootstrap-credentials");
    const credentialFile = bootstrapCredentialsPath();
    const credentialDocument = JSON.parse(readFileSync(credentialFile, "utf8")) as {
      version: number;
      credentials: Array<{ userId?: number; username: string; password: string; createdAt: string }>;
    };
    expect(credentialDocument.version).toBe(1);
    expect(credentialDocument.credentials).toHaveLength(1);
    const bootstrap = credentialDocument.credentials[0];
    expect(bootstrap.username).toBe("admin");
    expect(bootstrap.userId).toBe(admin.id);
    expect(bootstrap.password).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(bootstrap.password).not.toBe("12345678");
    if (process.platform !== "win32") expect(statSync(credentialFile).mode & 0o777).toBe(0o600);

    const { verifyPassword } = await import("@/lib/password");
    expect(verifyPassword(bootstrap.password, admin.passwordHash)).toBe(true);
    expect(verifyPassword("12345678", admin.passwordHash)).toBe(false);
    const originalHash = admin.passwordHash;

    const { loginUser, logoutUser } = await import("@/actions/auth");
    const samePassword = await loginUser(undefined, form({
      username: "admin",
      password: bootstrap.password,
      newPassword: bootstrap.password,
      confirmPassword: bootstrap.password,
    }));
    expect(samePassword).toMatchObject({ mustChange: true });
    expect(samePassword.error).toContain("تختلف");
    expect((await db.select().from(users))[0].passwordHash).toBe(originalHash);
    expect(existsSync(credentialFile)).toBe(true);

    const chosenPassword = "Owner-selected-Passw0rd!";
    const changed = await loginUser(undefined, form({
      username: "admin",
      password: bootstrap.password,
      newPassword: chosenPassword,
      confirmPassword: chosenPassword,
    }));
    expect(changed).toEqual({ success: "تم تغيير كلمة المرور، سجّل دخولك" });
    expect(existsSync(credentialFile)).toBe(false);
    const [activated] = await db.select().from(users);
    expect(activated.mustChangePassword).toBe(0);
    expect(activated.passwordHash).not.toBe(originalHash);
    expect(verifyPassword(chosenPassword, activated.passwordHash)).toBe(true);
    expect(verifyPassword(bootstrap.password, activated.passwordHash)).toBe(false);

    await expect(loginUser(undefined, form({ username: "admin", password: chosenPassword })))
      .rejects.toThrow("NEXT_REDIRECT:/");
    expect(await db.select().from(sessions)).toHaveLength(1);
    const { SESSION_COOKIE, verifySession } = await import("@/lib/session");
    const raw = request.jar.get(SESSION_COOKIE)!;
    expect(verifySession(raw)?.sessionId).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const { resolveSessionCookie } = await import("@/lib/session-store");
    expect((await resolveSessionCookie(raw))?.user.id).toBe(admin.id);

    await expect(logoutUser()).rejects.toThrow("NEXT_REDIRECT:/login");
    expect(request.jar.has(SESSION_COOKIE)).toBe(false);
    expect(await resolveSessionCookie(raw)).toBeNull();

    // A second process preserves the completed hash and does not recreate the
    // administrator or another bootstrap credential file.
    const second = await boot();
    expect(await second.db.select().from(second.schema.users)).toHaveLength(1);
    expect((await second.db.select().from(second.schema.users))[0].passwordHash).toBe(activated.passwordHash);
    expect(existsSync(credentialFile)).toBe(false);
  });
});

describe("legacy credential migration", () => {
  it("rotates only NULL and still-forced-default accounts, with unique secrets and preserved completed hashes", async () => {
    const first = await boot();
    const { users } = first.schema;
    const { eq, sql } = await import("drizzle-orm");
    const { hashPassword, verifyPassword } = await import("@/lib/password");
    const [admin] = await first.db.select().from(users);
    const adminHash = hashPassword("Completed-admin-Passw0rd!");
    await first.db.update(users).set({ passwordHash: adminHash, mustChangePassword: 0 }).where(eq(users.id, admin.id));

    const forcedDefaultHash = hashPassword("12345678");
    const completedHash = hashPassword("Completed-user-Passw0rd!");
    const temporaryHash = hashPassword("Admin-issued-Passw0rd!");
    await first.db.insert(users).values([
      {
        name: "Legacy NULL", username: "legacy.null", email: "legacy.null@example.com",
        role: "staff", passwordHash: null, mustChangePassword: 0,
      },
      {
        name: "Forced shared", username: "legacy.default", email: "legacy.default@example.com",
        role: "staff", passwordHash: forcedDefaultHash, mustChangePassword: 1,
      },
      {
        name: "Completed", username: "completed", email: "completed@example.com",
        role: "staff", passwordHash: completedHash, mustChangePassword: 0,
      },
      {
        name: "Admin temporary", username: "temporary", email: "temporary@example.com",
        role: "staff", passwordHash: temporaryHash, mustChangePassword: 1,
      },
    ]);
    const { bootstrapCredentialsPath } = await import("@/lib/bootstrap-credentials");
    const credentialFile = bootstrapCredentialsPath();
    rmSync(credentialFile, { force: true }); // completed admin credential was consumed

    const second = await boot();
    const migrated = await second.db.select().from(users).orderBy(users.id);
    expect(migrated).toHaveLength(5);
    expect(migrated.find((user) => user.id === admin.id)?.passwordHash).toBe(adminHash);
    expect(migrated.find((user) => user.username === "completed")?.passwordHash).toBe(completedHash);
    expect(migrated.find((user) => user.username === "temporary")?.passwordHash).toBe(temporaryHash);
    const forced = migrated.find((user) => user.username === "legacy.default")!;
    expect(forced.passwordHash).not.toBe(forcedDefaultHash);
    expect(verifyPassword("12345678", forced.passwordHash)).toBe(false);

    const document = JSON.parse(readFileSync(credentialFile, "utf8")) as {
      credentials: Array<{ userId?: number; username: string; password: string }>;
    };
    expect(document.credentials.map((entry) => entry.username).sort()).toEqual(["legacy.default", "legacy.null"]);
    expect(new Set(document.credentials.map((entry) => entry.password)).size).toBe(2);
    for (const entry of document.credentials) {
      expect(entry.password).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(entry.password).not.toBe("12345678");
      const user = migrated.find((candidate) => candidate.username === entry.username)!;
      expect(entry.userId).toBe(user.id);
      expect(verifyPassword(entry.password, user.passwordHash)).toBe(true);
      expect(user.mustChangePassword).toBe(1);
    }
    expect(await second.db.select().from(second.schema.sessions)).toHaveLength(0);
    const version = await second.db.all(sql`PRAGMA user_version`) as Array<{ user_version: number }>;
    expect(version[0].user_version).toBe(4);

    const fileBefore = readFileSync(credentialFile, "utf8");
    const hashesBefore = migrated.map((user) => user.passwordHash);
    const third = await boot();
    expect((await third.db.select().from(users).orderBy(users.id)).map((user) => user.passwordHash)).toEqual(hashesBefore);
    expect(readFileSync(credentialFile, "utf8")).toBe(fileBefore);
  });
});

describe("server-side session replay, actor identity and expiry", () => {
  it("keeps the real actor during impersonation and rejects revoked, inactive and expired sessions", async () => {
    const { db, schema } = await boot();
    const { users, sessions } = schema;
    const { eq } = await import("drizzle-orm");
    const [admin] = await db.select().from(users);
    const { hashPassword } = await import("@/lib/password");
    const [other] = await db.insert(users).values({
      name: "Effective user", username: "effective", email: "effective@example.com",
      role: "staff", active: 1, passwordHash: hashPassword("Effective-Passw0rd!"),
    }).returning();
    const store = await import("@/lib/session-store");

    const first = await store.createServerSession(admin.id);
    const second = await store.createServerSession(admin.id);
    expect(first.id).not.toBe(second.id);
    await store.setSessionEffectiveUser(first.id, other.id);
    const impersonated = await store.resolveSessionCookie(first.cookieValue);
    expect(impersonated?.user.id).toBe(other.id);
    expect(impersonated?.actor.id).toBe(admin.id);

    await store.revokeSession(first.id);
    expect(await store.resolveSessionCookie(first.cookieValue)).toBeNull();
    expect((await store.resolveSessionCookie(second.cookieValue))?.user.id).toBe(admin.id);
    await store.revokeAllUserSessions(admin.id);
    expect(await store.resolveSessionCookie(second.cookieValue)).toBeNull();

    const effectiveSession = await store.createServerSession(other.id, admin.id);
    await db.update(users).set({ active: 0 }).where(eq(users.id, other.id));
    expect(await store.resolveSessionCookie(effectiveSession.cookieValue)).toBeNull();
    await db.update(users).set({ active: 1 }).where(eq(users.id, other.id));
    expect((await store.resolveSessionCookie(effectiveSession.cookieValue))?.actor.id).toBe(admin.id);
    await db.update(users).set({ active: 0 }).where(eq(users.id, admin.id));
    expect(await store.resolveSessionCookie(effectiveSession.cookieValue)).toBeNull();
    await db.update(users).set({ active: 1 }).where(eq(users.id, admin.id));

    const expired = await store.createServerSession(other.id, admin.id);
    await db.update(sessions).set({ expiresAt: new Date(Date.now() - 1000).toISOString() })
      .where(eq(sessions.id, expired.id));
    expect(await store.resolveSessionCookie(expired.cookieValue)).toBeNull();

    const past = await store.createServerSession(other.id, admin.id, new Date(Date.now() - 31 * 24 * 60 * 60 * 1000));
    expect(await store.resolveSessionCookie(past.cookieValue)).toBeNull();
  });
});

describe("real user-action authorization and inactive edits", () => {
  it("does not report permission failures as success and preserves inactive/last-admin state", async () => {
    const { db, schema } = await boot();
    const { users } = schema;
    const { eq } = await import("drizzle-orm");
    const { hashPassword } = await import("@/lib/password");
    const [admin] = await db.select().from(users);
    const [inactive] = await db.insert(users).values({
      name: "Inactive", username: "inactive", email: "inactive@example.com",
      role: "staff", active: 0, passwordHash: hashPassword("Inactive-Passw0rd!"),
    }).returning();
    const store = await import("@/lib/session-store");
    const { SESSION_COOKIE } = await import("@/lib/session");
    const adminSession = await store.createServerSession(admin.id);
    request.jar.set(SESSION_COOKIE, adminSession.cookieValue);

    const actions = await import("@/actions/users");
    const inactiveEdit = await actions.updateUser(form({
      id: String(inactive.id), name: inactive.name, username: inactive.username,
      email: inactive.email, role: "staff",
    }));
    expect(inactiveEdit).toEqual({ ok: true });
    expect((await db.select().from(users).where(eq(users.id, inactive.id)))[0].active).toBe(0);

    const deactivated = await actions.deleteUser(form({ id: String(inactive.id) }));
    expect(deactivated).toEqual({ ok: true });
    expect(await db.select().from(users).where(eq(users.id, inactive.id))).toHaveLength(1);

    const selfDemotion = await actions.updateUser(form({
      id: String(admin.id), name: admin.name, username: admin.username,
      email: admin.email, role: "staff",
    }));
    expect(selfDemotion).toMatchObject({ ok: false, code: 409 });
    expect((await db.select().from(users).where(eq(users.id, admin.id)))[0]).toMatchObject({ role: "admin", active: 1 });

    const [staff] = await db.insert(users).values({
      name: "Staff", username: "staff", email: "staff@example.com",
      role: "staff", active: 1, passwordHash: hashPassword("Staff-Passw0rd!"),
    }).returning();
    const staffSession = await store.createServerSession(staff.id);
    request.jar.set(SESSION_COOKIE, staffSession.cookieValue);
    const denied = await actions.createUser(form({
      name: "Denied", username: "denied", email: "denied@example.com",
      password: "Denied-Passw0rd!", role: "staff",
    }));
    expect(denied).toMatchObject({ ok: false, code: 403 });
    expect(await db.select().from(users).where(eq(users.username, "denied"))).toHaveLength(0);
  });
});
