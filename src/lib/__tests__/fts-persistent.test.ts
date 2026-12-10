// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const root = mkdtempSync(path.join(tmpdir(), "edms-fts-persistent-"));

async function setup() {
  vi.stubEnv("DATABASE_URL", `file:${path.join(root, "edms.db").replace(/\\/g, "/")}`);
  vi.stubEnv("EDMS_STORAGE_DIR", path.join(root, "storage"));
  const { ensureSeeded } = await import("@/lib/seed");
  await ensureSeeded();
  const { db, client } = await import("@/db");
  const schema = await import("@/db/schema");
  const [admin] = await db.select().from(schema.users).limit(1);
  const [department] = await db.insert(schema.departments).values({ name: "إدارة الاختبار" }).returning();
  const [otherDepartment] = await db.insert(schema.departments).values({ name: "إدارة أخرى" }).returning();
  const userValues = [
    { name: "موظف", username: "fts-staff", email: "fts-staff@example.test", role: "staff" as const },
    { name: "مشرف", username: "fts-manager", email: "fts-manager@example.test", role: "manager" as const },
    { name: "خارجي", username: "fts-outsider", email: "fts-outsider@example.test", role: "staff" as const },
  ];
  const [staff, manager] = await db.insert(schema.users).values(
    userValues.slice(0, 2).map((user) => ({ ...user, departmentId: department.id })),
  ).returning();
  const [outsider] = await db.insert(schema.users).values({
    ...userValues[2],
    departmentId: otherDepartment.id,
  }).returning();
  return { db, client, schema, admin, department, otherDepartment, staff, manager, outsider };
}

let context: Awaited<ReturnType<typeof setup>>;
let accessibleId = 0;
let confidentialId = 0;
let outsideId = 0;

beforeAll(async () => {
  context = await setup();
});

beforeEach(async () => {
  await context.db.delete(context.schema.documents);
  const base = {
    storageKey: "documents/fts-test.txt",
    originalName: "fts-test.txt",
    fileName: "fts-test.txt",
    mimeType: "text/plain",
    fileSize: 10,
    ocrProcessed: 1,
  };
  const rows = await context.db.insert(context.schema.documents).values([
    {
      ...base,
      title: "لقبفريد عقد التوريد",
      description: "وصففريد للمستند",
      contentText: "متنفريد في المحتوى",
      ocrText: "ضوئيفريد من المسح",
      storageKey: "documents/fts-accessible.txt",
      fileName: "fts-accessible.txt",
      departmentId: context.department.id,
      uploadedById: context.staff.id,
      confidential: 0,
    },
    {
      ...base,
      title: "مستند سري مشترك",
      description: "سري للغاية",
      contentText: "مشتركفريد",
      ocrText: "سري",
      storageKey: "documents/fts-confidential.txt",
      fileName: "fts-confidential.txt",
      departmentId: context.department.id,
      uploadedById: context.admin.id,
      confidential: 1,
    },
    {
      ...base,
      title: "مستند إدارة أخرى",
      description: "خارج النطاق",
      contentText: "مشتركفريد",
      ocrText: "خارجي",
      storageKey: "documents/fts-outside.txt",
      fileName: "fts-outside.txt",
      departmentId: context.otherDepartment.id,
      uploadedById: context.outsider.id,
      confidential: 0,
    },
  ]).returning({ id: context.schema.documents.id });
  [accessibleId, confidentialId, outsideId] = rows.map((row) => row.id);
});

afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe("persistent documents_fts search", () => {
  it("backfills only a missing row and matches title, description, content_text and ocr_text", async () => {
    const { searchSpotlightDocuments, syncDocumentsFts5 } = await import("@/lib/fts");
    await context.client.execute({ sql: "DELETE FROM documents_fts WHERE rowid = ?", args: [accessibleId] });
    expect(await syncDocumentsFts5()).toBe(true);

    for (const term of ["لقبفريد", "وصففريد", "متنفريد", "ضوئيفريد"]) {
      const results = await searchSpotlightDocuments(context.admin, term);
      expect(results.map((result) => result.id)).toContain(accessibleId);
    }
    const tempTables = await context.db.all<{ name: string }>(
      (await import("drizzle-orm")).sql`SELECT name FROM temp.sqlite_master WHERE name = 'documents_fts'`,
    );
    expect(tempTables).toEqual([]);
  });

  it("applies RBAC inside the FTS candidate query and never returns hidden matches", async () => {
    const { searchSpotlightDocuments } = await import("@/lib/fts");
    const staffResults = await searchSpotlightDocuments(context.staff, "مشتركفريد", 20);
    expect(staffResults.map((result) => result.id)).not.toContain(confidentialId);
    expect(staffResults.map((result) => result.id)).not.toContain(outsideId);

    const managerResults = await searchSpotlightDocuments(context.manager, "مشتركفريد", 20);
    expect(managerResults.map((result) => result.id)).toContain(confidentialId);
    expect(managerResults.map((result) => result.id)).not.toContain(outsideId);

    const adminResults = await searchSpotlightDocuments(context.admin, "مشتركفريد", 20);
    expect(adminResults.map((result) => result.id)).toEqual(expect.arrayContaining([confidentialId, outsideId]));
  });

  it("keeps malformed MATCH input on a safe RBAC-filtered fallback", async () => {
    const { searchSpotlightDocuments } = await import("@/lib/fts");
    for (const malformed of ['"""', "* OR (", ":", " NEAR/0 "]) {
      const results = await searchSpotlightDocuments(context.staff, malformed, 50);
      expect(results.map((result) => result.id)).not.toContain(confidentialId);
      expect(results.map((result) => result.id)).not.toContain(outsideId);
    }
    expect(await searchSpotlightDocuments(null, "مشتركفريد")).toEqual([]);
  });

  it("quotes user tokens instead of allowing FTS operators", async () => {
    const { buildFts5MatchQuery } = await import("@/lib/fts");
    expect(buildFts5MatchQuery('abc" OR *')).toBe('"abc"""* AND "OR"*');
    expect(buildFts5MatchQuery("***")).toBeNull();
    expect(buildFts5MatchQuery("عقد توريد")).toBe('"عقد"* AND "توريد"*');
  });
});
