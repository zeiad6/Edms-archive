// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { User } from "@/db/schema";

const root = mkdtempSync(path.join(tmpdir(), "edms-trash-page-"));
const state = vi.hoisted(() => ({ user: null as User | null, props: null as any }));

vi.mock("@/lib/server-lang", () => ({ getServerLang: async () => "ar" }));
vi.mock("@/components/ui", () => ({ PageHeader: () => null }));
vi.mock("@/components/trash-client", () => ({
  default: (props: unknown) => {
    state.props = props;
    return null;
  },
}));
vi.mock("@/lib/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/server")>();
  return { ...actual, getCurrentUser: async () => state.user };
});

beforeAll(async () => {
  vi.resetModules();
  vi.stubEnv("DATABASE_URL", `file:${path.join(root, "data", "edms.db").replace(/\\/g, "/")}`);
  vi.stubEnv("EDMS_DATA_DIR", path.join(root, "data"));
  vi.stubEnv("EDMS_STORAGE_DIR", path.join(root, "storage"));
  const { ensureSeeded } = await import("@/lib/seed");
  await ensureSeeded();
});

afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe("TrashPage", () => {
  it("uses the authorized SQL total and paginates all 205 rows rather than confirming a 200-row cap", async () => {
    const { db } = await import("@/db");
    const { departments, documents, users } = await import("@/db/schema");
    const { eq } = await import("drizzle-orm");
    const { default: TrashPage } = await import("../page");
    const [admin] = await db.select().from(users).where(eq(users.role, "admin")).limit(1);
    const [otherDepartment] = await db.insert(departments).values({
      name: "trash-other",
      code: "TRASH-OTHER",
    }).returning();
    const [manager] = await db.insert(users).values({
      name: "trash-manager",
      username: "trash-manager",
      email: "trash-manager@example.test",
      role: "manager",
      departmentId: otherDepartment.id,
      active: 1,
    }).returning();

    const deletedAt = new Date().toISOString();
    const rows = Array.from({ length: 205 }, (_, index) => ({
      title: `trash-page-${index}`,
      storageKey: `documents/2026/01/trash-page-${index}.txt`,
      originalName: `trash-page-${index}.txt`,
      fileName: `trash-page-${index}.txt`,
      mimeType: "text/plain",
      fileSize: 1,
      uploadedById: index === 204 ? manager.id : admin.id,
      departmentId: index === 204 ? otherDepartment.id : admin.departmentId,
      deletedAt,
    }));
    await db.insert(documents).values(rows);

    state.user = admin;
    const adminPage = await TrashPage({ searchParams: Promise.resolve({ page: "5" }) });
    state.props = (adminPage as any).props.children[1].props;
    expect(state.props.totalCount).toBe(205);
    expect(state.props.totalSize).toBe(205);
    expect(state.props.totalPages).toBe(5);
    expect(state.props.currentPage).toBe(5);
    expect(state.props.deletedDocs).toHaveLength(205 - 4 * 50);
    expect(state.props.canPurge).toBe(true);

    state.user = manager;
    const managerPage = await TrashPage({ searchParams: Promise.resolve({ page: "1" }) });
    state.props = (managerPage as any).props.children[1].props;
    expect(state.props.totalCount).toBe(1);
    expect(state.props.totalSize).toBe(1);
    expect(state.props.deletedDocs).toHaveLength(1);
    expect(state.props.deletedDocs[0].title).toBe("trash-page-204");
    expect(state.props.canPurge).toBe(false);
  });
});
