// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const root = mkdtempSync(path.join(tmpdir(), "edms-reports-"));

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

describe("getReportsData", () => {
  it("returns finite zero/nonzero totals and consistently scopes live rows", async () => {
    const { db } = await import("@/db");
    const { departments, documents, users } = await import("@/db/schema");
    const { eq } = await import("drizzle-orm");
    const { getReportsData } = await import("@/lib/reports");

    await db.delete(documents);
    const empty = await getReportsData();
    expect(empty.totalDocs).toBe(0);
    expect(empty.totalSize).toBe(0);
    expect(empty.docsByDept).toEqual([]);
    expect(empty.byStatus).toEqual([]);

    const [admin] = await db.select().from(users).where(eq(users.role, "admin")).limit(1);
    const [otherDepartment] = await db.insert(departments).values({
      name: "reports-department",
      code: "REPORTS",
    }).returning();
    const [manager] = await db.insert(users).values({
      name: "reports-manager",
      username: "reports-manager",
      email: "reports-manager@example.test",
      role: "manager",
      departmentId: otherDepartment.id,
      active: 1,
    }).returning();

    await db.insert(documents).values([
      {
        title: "admin department",
        storageKey: "documents/2026/01/report-a.txt",
        originalName: "a.txt",
        fileName: "a.txt",
        mimeType: "text/plain",
        fileSize: 100,
        docType: "عقد",
        departmentId: admin.departmentId,
        uploadedById: admin.id,
      },
      {
        title: "manager department",
        storageKey: "documents/2026/01/report-b.txt",
        originalName: "b.txt",
        fileName: "b.txt",
        mimeType: "text/plain",
        fileSize: 200,
        docType: "تقرير",
        departmentId: otherDepartment.id,
        uploadedById: admin.id,
      },
      {
        title: "manager upload",
        storageKey: "documents/2026/01/report-c.txt",
        originalName: "c.txt",
        fileName: "c.txt",
        mimeType: "text/plain",
        fileSize: 300,
        docType: "تقرير",
        departmentId: admin.departmentId,
        uploadedById: manager.id,
      },
      {
        title: "deleted",
        storageKey: "documents/2026/01/report-deleted.txt",
        originalName: "deleted.txt",
        fileName: "deleted.txt",
        mimeType: "text/plain",
        fileSize: 400,
        docType: "تقرير",
        departmentId: otherDepartment.id,
        uploadedById: manager.id,
        deletedAt: new Date().toISOString(),
      },
    ]);

    const legacyAdminReport = await getReportsData();
    expect(legacyAdminReport.totalDocs).toBe(3);
    expect(legacyAdminReport.totalSize).toBe(600);

    const adminReport = await getReportsData(admin);
    expect(adminReport.totalDocs).toBe(3);
    expect(adminReport.totalSize).toBe(600);
    expect(Number.isFinite(adminReport.totalDocs)).toBe(true);
    expect(adminReport.byStatus.reduce((sum, row) => sum + row.count, 0)).toBe(adminReport.totalDocs);
    expect(adminReport.docsByDept.reduce((sum, row) => sum + row.count, 0)).toBe(adminReport.totalDocs);

    const managerReport = await getReportsData(manager);
    expect(managerReport.totalDocs).toBe(2);
    expect(managerReport.totalSize).toBe(500);
    expect(managerReport.byType.reduce((sum, row) => sum + row.count, 0)).toBe(2);
    expect(managerReport.monthly.reduce((sum, row) => sum + row.count, 0)).toBe(2);
  });
});
