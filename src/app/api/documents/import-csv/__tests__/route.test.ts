// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import type { User } from "@/db/schema";

const root = mkdtempSync(path.join(tmpdir(), "edms-csv-import-"));
const state = vi.hoisted(() => ({ user: null as User | null, keySequence: 0 }));

vi.mock("@/lib/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/server")>();
  return {
    ...actual,
    getCurrentUser: async () => state.user,
    genKey: (ext: string) => `documents/2026/01/import-${++state.keySequence}.${ext}`,
  };
});
vi.mock("@/lib/ocr-jobs", () => ({ runUploadOcr: vi.fn(async () => {}) }));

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

function request(rows: Record<string, string>[], mapping: Record<string, string>) {
  return new NextRequest("http://localhost/api/documents/import-csv", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ rows, mapping }),
  });
}

describe("POST /api/documents/import-csv", () => {
  it("rolls back document and placeholder bytes when atomic tag attachment fails", async () => {
    const { db } = await import("@/db");
    const { documents, tags, users } = await import("@/db/schema");
    const { eq, sql } = await import("drizzle-orm");
    const { resolveKey } = await import("@/lib/server");
    const { POST } = await import("../route");
    const [admin] = await db.select().from(users).where(eq(users.role, "admin")).limit(1);
    state.user = admin;
    const [tag] = await db.insert(tags).values({ name: "atomic-tag" }).returning();
    await db.run(sql`CREATE TRIGGER fail_csv_document_tag
      BEFORE INSERT ON document_tags BEGIN SELECT RAISE(ABORT, 'injected tag failure'); END`);

    const attemptedSequence = state.keySequence + 1;
    let payload: any;
    try {
      const response = await POST(request(
        [{ Title: "atomic CSV", Tags: tag.name }],
        { title: "Title", tags: "Tags" },
      ));
      payload = await response.json();
    } finally {
      await db.run(sql`DROP TRIGGER fail_csv_document_tag`);
    }

    expect(payload.imported).toBe(0);
    expect(payload.failed).toBe(1);
    expect(payload.results[0].error).toBe("تعذّر استيراد هذا السجل");
    expect(payload.results[0].error).not.toContain("injected");
    expect(await db.select().from(documents).where(eq(documents.title, "atomic CSV"))).toHaveLength(0);
    expect(state.keySequence).toBe(attemptedSequence);
    expect(existsSync(resolveKey(`documents/2026/01/import-${attemptedSequence}.txt`))).toBe(false);
  });

  it("validates dates and resolves same-named folders in the requested department", async () => {
    const { db } = await import("@/db");
    const { departments, documentTags, documents, folders, tags, users } = await import("@/db/schema");
    const { eq } = await import("drizzle-orm");
    const { POST } = await import("../route");
    const { runUploadOcr } = await import("@/lib/ocr-jobs");
    const [admin] = await db.select().from(users).where(eq(users.role, "admin")).limit(1);
    state.user = admin;
    const [otherDepartment] = await db.insert(departments).values({
      name: "CSV other",
      code: "CSV-OTHER",
    }).returning();
    await db.insert(folders).values([
      { name: "Shared", departmentId: admin.departmentId },
      { name: "Shared", departmentId: otherDepartment.id },
    ]);
    const [tag] = await db.insert(tags).values({ name: "successful-tag" }).returning();

    const invalidResponse = await POST(request(
      [{ Title: "bad date", Date: "2024-02-30" }],
      { title: "Title", docDate: "Date" },
    ));
    const invalid = await invalidResponse.json();
    expect(invalid.failed).toBe(1);
    expect(invalid.results[0].error).toContain("YYYY-MM-DD");
    expect(await db.select().from(documents).where(eq(documents.title, "bad date"))).toHaveLength(0);

    const validResponse = await POST(request(
      [{ Title: "valid CSV", Department: otherDepartment.name, Folder: "Shared", Tags: tag.name, Date: "2024-02-29" }],
      { title: "Title", department: "Department", folder: "Folder", tags: "Tags", docDate: "Date" },
    ));
    const valid = await validResponse.json();
    expect(valid.imported).toBe(1);
    const [doc] = await db.select().from(documents).where(eq(documents.title, "valid CSV")).limit(1);
    expect(doc.departmentId).toBe(otherDepartment.id);
    const [folder] = await db.select().from(folders).where(eq(folders.id, doc.folderId!)).limit(1);
    expect(folder.departmentId).toBe(otherDepartment.id);
    expect(doc.docDate).toBe("2024-02-29");
    expect(await db.select().from(documentTags).where(eq(documentTags.documentId, doc.id))).toHaveLength(1);
    expect(runUploadOcr).toHaveBeenCalledWith(doc.id, doc.storageKey, expect.objectContaining({ id: admin.id }));
  });
});
