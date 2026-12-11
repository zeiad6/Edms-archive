// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import type { User } from "@/db/schema";

const root = mkdtempSync(path.join(tmpdir(), "edms-quick-folder-"));
const state = vi.hoisted(() => ({ user: null as User | null }));

vi.mock("@/lib/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/server")>();
  return { ...actual, getCurrentUser: async () => state.user };
});

beforeAll(async () => {
  vi.resetModules();
  vi.stubEnv("DATABASE_URL", `file:${path.join(root, "data", "edms.db").replace(/\\/g, "/")}`);
  vi.stubEnv("EDMS_DATA_DIR", path.join(root, "data"));
  const { ensureSeeded } = await import("@/lib/seed");
  await ensureSeeded();
});

afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

function request(name: string, departmentId: number) {
  const form = new FormData();
  form.set("name", name);
  form.set("departmentId", String(departmentId));
  return new NextRequest("http://localhost/api/quick/folder", { method: "POST", body: form });
}

describe("POST /api/quick/folder", () => {
  it("pins managers to their own department while allowing global admins", async () => {
    const { db } = await import("@/db");
    const { departments, folders, users } = await import("@/db/schema");
    const { and, eq } = await import("drizzle-orm");
    const { POST } = await import("../route");
    const [admin] = await db.select().from(users).where(eq(users.role, "admin")).limit(1);
    const [other] = await db.insert(departments).values({ name: "folder-other", code: "FOLDER-OTHER" }).returning();
    const [manager] = await db.insert(users).values({
      name: "folder-manager",
      username: "folder-manager",
      email: "folder-manager@example.test",
      role: "manager",
      departmentId: admin.departmentId,
      active: 1,
    }).returning();

    state.user = manager;
    const denied = await POST(request("manager foreign", other.id));
    expect(denied.status).toBe(403);
    expect(await db.select().from(folders).where(eq(folders.name, "manager foreign"))).toHaveLength(0);

    const own = await POST(request("manager own", admin.departmentId!));
    expect(own.status).toBe(200);
    const [ownFolder] = await db.select().from(folders).where(and(
      eq(folders.name, "manager own"),
      eq(folders.departmentId, admin.departmentId!),
    ));
    expect(ownFolder).toBeDefined();

    state.user = admin;
    const global = await POST(request("admin other", other.id));
    expect(global.status).toBe(200);
    const [adminFolder] = await db.select().from(folders).where(and(
      eq(folders.name, "admin other"),
      eq(folders.departmentId, other.id),
    ));
    expect(adminFolder).toBeDefined();
  });
});
