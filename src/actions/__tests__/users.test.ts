// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { hashPassword, verifyPassword } from "@/lib/password";

const mocks = vi.hoisted(() => {
  type StoredUser = {
    id: number;
    username: string;
    email: string;
    name?: string;
    role?: string;
    active?: number;
    passwordHash?: string | null;
  };
  const store: StoredUser[] = [];
  const selectResults: unknown[][] = [];
  let nextId = 1;
  let lastInsert: Record<string, unknown> | null = null;
  let lastUpdate: Record<string, unknown> | null = null;

  const uniqueError = (column: string) => new Error(`UNIQUE constraint failed: users.${column}`);
  const dbInsert = vi.fn((_table: unknown) => ({
    values: (values: Record<string, unknown>) => ({
      returning: async () => {
        lastInsert = values;
        const username = String(values.username ?? "");
        const email = String(values.email ?? "");
        if (store.some((u) => u.username === username)) throw uniqueError("username");
        if (store.some((u) => u.email === email)) throw uniqueError("email");
        const row = { id: nextId++, ...values };
        store.push(row as unknown as StoredUser);
        return [{ id: row.id }];
      },
    }),
  }));
  const dbUpdate = vi.fn((_table: unknown) => ({
    set: (values: Record<string, unknown>) => ({
      where: async () => {
        lastUpdate = values;
        const username = String(values.username ?? "");
        const email = String(values.email ?? "");
        if (username && store.some((u) => u.username === username)) throw uniqueError("username");
        if (email && store.some((u) => u.email === email)) throw uniqueError("email");
      },
    }),
  }));
  const dbSelect = vi.fn(() => ({
    from: () => ({
      where: () => {
        const result = selectResults.shift() ?? [];
        return {
          limit: async () => result,
          then: (onFulfilled?: (value: unknown[]) => unknown, onRejected?: (reason: unknown) => unknown) =>
            Promise.resolve(result).then(onFulfilled, onRejected),
        };
      },
    }),
  }));
  const db = {
    insert: dbInsert,
    update: dbUpdate,
    select: dbSelect,
    transaction: async (callback: (tx: any) => unknown) => callback(db),
  };
  const actor = {
    id: 1,
    name: "مدير النظام",
    username: "admin",
    email: "admin@example.com",
    role: "admin",
    active: 1,
  };
  const getCurrentAuthContext = vi.fn(async () => ({
    user: actor,
    actor,
    session: { id: "s".repeat(43), userId: 1, actorId: 1 },
  }));

  return {
    db,
    dbInsert,
    dbUpdate,
    dbSelect,
    selectResults,
    getCurrentAuthContext,
    logAudit: vi.fn(async () => {}),
    revalidatePath: vi.fn(),
    revokeAllUserSessions: vi.fn(async () => {}),
    removeBootstrapCredential: vi.fn(async () => {}),
    get lastInsert() { return lastInsert; },
    get lastUpdate() { return lastUpdate; },
    seed(u: StoredUser) { store.push({ id: nextId++, ...u }); },
    reset() {
      store.length = 0;
      selectResults.length = 0;
      nextId = 1;
      lastInsert = null;
      lastUpdate = null;
    },
  };
});

vi.mock("@/db", () => ({ db: mocks.db }));
vi.mock("@/lib/server", () => ({
  getCurrentAuthContext: mocks.getCurrentAuthContext,
  logAudit: mocks.logAudit,
}));
vi.mock("@/lib/session-store", () => ({ revokeAllUserSessions: mocks.revokeAllUserSessions }));
vi.mock("@/lib/bootstrap-credentials", () => ({ removeBootstrapCredential: mocks.removeBootstrapCredential }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));

import { createUser, deleteUser, updateUser } from "@/actions/users";

function target(overrides: Record<string, unknown> = {}) {
  return {
    id: 5,
    name: "أحمد محمد",
    email: "ahmed@example.com",
    username: "ahmed",
    role: "staff",
    active: 1,
    passwordHash: null,
    ...overrides,
  };
}

function baseCreateForm() {
  const fd = new FormData();
  fd.set("name", "أحمد محمد");
  fd.set("email", "ahmed@example.com");
  fd.set("username", "ahmed");
  fd.set("password", "StrongPass123");
  fd.set("role", "staff");
  return fd;
}

function baseUpdateForm() {
  const fd = new FormData();
  fd.set("id", "5");
  fd.set("name", "أحمد محمد");
  fd.set("email", "ahmed@example.com");
  fd.set("username", "ahmed");
  fd.set("role", "staff");
  fd.set("active", "on");
  return fd;
}

beforeEach(() => {
  mocks.reset();
  vi.clearAllMocks();
});

describe("createUser", () => {
  it("stores a salted hash, forces a change and returns explicit success", async () => {
    const fd = baseCreateForm();
    fd.set("username", "Ahmed");
    await expect(createUser(fd)).resolves.toEqual({ ok: true });
    expect(mocks.lastInsert!.username).toBe("ahmed");
    expect(verifyPassword("StrongPass123", mocks.lastInsert!.passwordHash as string)).toBe(true);
    expect(mocks.lastInsert!.mustChangePassword).toBe(1);
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/users");
  });

  it("rejects short passwords and duplicate identities", async () => {
    const short = baseCreateForm();
    short.set("password", "1234567");
    await expect(createUser(short)).rejects.toThrow("كلمة المرور يجب أن تكون 8 أحرف على الأقل");

    mocks.seed({ username: "ahmed", email: "other@example.com" });
    await expect(createUser(baseCreateForm())).rejects.toThrow("اسم الدخول مستخدم مسبقاً");
  });
});

describe("updateUser administration invariants", () => {
  it("resets a password and revokes all target sessions", async () => {
    mocks.selectResults.push([target()]);
    const fd = baseUpdateForm();
    fd.set("newPassword", "NewPass123");
    await expect(updateUser(fd)).resolves.toEqual({ ok: true });
    expect(verifyPassword("NewPass123", mocks.lastUpdate!.passwordHash as string)).toBe(true);
    expect(mocks.lastUpdate!.mustChangePassword).toBe(1);
    expect(mocks.revokeAllUserSessions).toHaveBeenCalledWith(5, mocks.db);
  });

  it("keeps an inactive account inactive when its checkbox is not selected", async () => {
    mocks.selectResults.push([target({ active: 0 })]);
    const fd = baseUpdateForm();
    fd.delete("active");
    await expect(updateUser(fd)).resolves.toEqual({ ok: true });
    expect(mocks.lastUpdate!.active).toBe(0);
    expect(mocks.lastUpdate!.passwordHash).toBeUndefined();
    expect(mocks.revokeAllUserSessions).not.toHaveBeenCalled();
  });

  it("rejects self-demotion and deactivation", async () => {
    mocks.selectResults.push([target({ id: 1, role: "admin" })]);
    const fd = baseUpdateForm();
    fd.set("id", "1");
    fd.set("role", "staff");
    fd.delete("active");
    const result = await updateUser(fd);
    expect(result.ok).toBe(false);
    expect(mocks.dbUpdate).not.toHaveBeenCalled();
  });

  it("rejects demoting the last active administrator", async () => {
    mocks.selectResults.push([target({ id: 2, role: "admin" })], [{ count: 1 }]);
    const fd = baseUpdateForm();
    fd.set("id", "2");
    fd.set("role", "manager");
    const result = await updateUser(fd);
    expect(result).toMatchObject({ ok: false, code: 409 });
    expect(mocks.dbUpdate).not.toHaveBeenCalled();
  });
});

describe("deleteUser", () => {
  it("soft-deactivates without deleting historical user records", async () => {
    mocks.selectResults.push([target()]);
    const fd = new FormData();
    fd.set("id", "5");
    await expect(deleteUser(fd)).resolves.toEqual({ ok: true });
    expect(mocks.lastUpdate).toEqual({ active: 0 });
    expect(mocks.revokeAllUserSessions).toHaveBeenCalledWith(5, mocks.db);
    expect(mocks.logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: "user.deactivate" }));
  });

  it("rejects deactivating the last active administrator", async () => {
    mocks.selectResults.push([target({ id: 2, role: "admin" })], [{ count: 1 }]);
    const fd = new FormData();
    fd.set("id", "2");
    const result = await deleteUser(fd);
    expect(result).toMatchObject({ ok: false, code: 409 });
    expect(mocks.dbUpdate).not.toHaveBeenCalled();
  });
});

describe("hashPassword action contract", () => {
  it("round-trips the helper used by the actions", () => {
    const hash = hashPassword("Contract@123");
    expect(verifyPassword("Contract@123", hash)).toBe(true);
    expect(verifyPassword("Wrong@123", hash)).toBe(false);
  });
});
