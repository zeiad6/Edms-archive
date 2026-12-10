// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { isValidElement, type ReactNode } from "react";
import { NextRequest } from "next/server";
import type { User } from "@/db/schema";

const root = mkdtempSync(path.join(tmpdir(), "edms-scoped-pages-"));
const state = vi.hoisted(() => ({ user: null as User | null }));

vi.mock("@/lib/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/server")>();
  return { ...actual, getCurrentUser: async () => state.user };
});
vi.mock("@/lib/server-lang", () => ({ getServerLang: async () => "ar" }));

interface FixtureDocument {
  id: number;
  title: string;
  departmentId: number;
  confidential: boolean;
  deleted: boolean;
  managerOwnUpload: boolean;
}

interface DocumentClientProps {
  rows: Array<{ id: number; title: string }>;
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
}

interface ApprovalClientProps {
  requests: Array<{ id: number; documentId: number; docTitle: string }>;
}

interface AuditClientProps {
  rows: Array<{ id: number }>;
}

interface PaginationProps {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

let admin: User;
let managerA: User;
let staffA: User;
let managerB: User;
let staffB: User;
let departmentA = 0;
let departmentB = 0;
let folderA = 0;
let folderB = 0;
const fixtureDocuments: FixtureDocument[] = [];
const approvalIds = new Map<number, number>();
const auditIds: number[] = [];

function findProps<T>(
  node: ReactNode,
  predicate: (props: Record<string, unknown>) => boolean,
): T | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const match = findProps<T>(child, predicate);
      if (match) return match;
    }
    return undefined;
  }
  if (!isValidElement(node)) return undefined;
  const props = node.props as Record<string, unknown>;
  if (predicate(props)) return props as unknown as T;
  return findProps<T>(props.children as ReactNode, predicate);
}

function liveDocuments() {
  return fixtureDocuments.filter((doc) => !doc.deleted);
}

function sortedIds(docs: Array<{ id: number }>) {
  return docs.map((doc) => doc.id).sort((a, b) => a - b);
}

async function readDocumentPage(user: User, page: number) {
  state.user = user;
  const { default: DocumentsPage } = await import("@/app/documents/page");
  const tree = await DocumentsPage({
    searchParams: Promise.resolve({ page: String(page), pageSize: "100" }),
  });
  const props = findProps<DocumentClientProps>(
    tree,
    (candidate) => Array.isArray(candidate.rows) && !!candidate.pagination,
  );
  expect(props).toBeDefined();
  return props!;
}

async function readApprovalPage(user: User, page: number) {
  state.user = user;
  const { default: ApprovalsPage } = await import("@/app/approvals/page");
  const tree = await ApprovalsPage({
    searchParams: Promise.resolve({ page: String(page), pageSize: "100" }),
  });
  const client = findProps<ApprovalClientProps>(tree, (candidate) => Array.isArray(candidate.requests));
  const nav = findProps<Record<string, number>>(
    tree,
    (candidate) => typeof candidate["data-total"] === "number",
  );
  expect(client).toBeDefined();
  expect(nav).toBeDefined();
  return {
    client: client!,
    pagination: {
      page: nav!["data-page"],
      pageSize: nav!["data-page-size"],
      total: nav!["data-total"],
      totalPages: nav!["data-total-pages"],
    } as PaginationProps,
  };
}

async function readAuditPage(page: number) {
  state.user = admin;
  const { default: AuditPage } = await import("@/app/audit/page");
  const tree = await AuditPage({
    searchParams: Promise.resolve({ page: String(page), pageSize: "100" }),
  });
  const client = findProps<AuditClientProps>(
    tree,
    (candidate) => Array.isArray(candidate.rows) && !candidate.pagination,
  );
  const nav = findProps<Record<string, number>>(
    tree,
    (candidate) => typeof candidate["data-total"] === "number",
  );
  expect(client).toBeDefined();
  expect(nav).toBeDefined();
  return {
    client: client!,
    pagination: {
      page: nav!["data-page"],
      pageSize: nav!["data-page-size"],
      total: nav!["data-total"],
      totalPages: nav!["data-total-pages"],
    } as PaginationProps,
  };
}

async function search(user: User, page: number, pageSize = 100) {
  state.user = user;
  const { POST } = await import("@/app/api/search/advanced/route");
  const request = new NextRequest("http://localhost/api/search/advanced", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      query: "Scoped",
      operator: "AND",
      docTypes: [],
      departments: [],
      tagIds: [],
      statuses: [],
      page,
      pageSize,
    }),
  });
  const response = await POST(request);
  return { response, body: await response.json() };
}

async function exportReport(user: User, type: string) {
  state.user = user;
  const { GET } = await import("@/app/api/reports/export/route");
  const response = await GET(new NextRequest(`http://localhost/api/reports/export?type=${type}`));
  return { response, text: await response.text() };
}

beforeAll(async () => {
  vi.resetModules();
  vi.stubEnv("DATABASE_URL", `file:${path.join(root, "data", "edms.db").replace(/\\/g, "/")}`);
  vi.stubEnv("EDMS_DATA_DIR", path.join(root, "data"));
  vi.stubEnv("EDMS_STORAGE_DIR", path.join(root, "storage"));
  const { ensureSeeded } = await import("@/lib/seed");
  await ensureSeeded();

  const { db } = await import("@/db");
  const {
    approvalRequests,
    auditLogs,
    departments,
    documents,
    folders,
    notifications,
    ocrJobs,
    users,
  } = await import("@/db/schema");
  await db.delete(notifications);
  await db.delete(approvalRequests);
  await db.delete(ocrJobs);
  await db.delete(documents);
  await db.delete(auditLogs);

  const [deptA, deptB] = await db.insert(departments).values([
    { name: "Scope A", code: "SCOPE-A" },
    { name: "Scope B", code: "SCOPE-B" },
  ]).returning();
  departmentA = deptA.id;
  departmentB = deptB.id;
  const [folderRowA, folderRowB] = await db.insert(folders).values([
    { name: "Scope folder A", departmentId: departmentA },
    { name: "Scope folder B", departmentId: departmentB },
  ]).returning();
  folderA = folderRowA.id;
  folderB = folderRowB.id;

  const userValues: Array<typeof users.$inferInsert> = [
    { name: "Scope admin", username: "scope-admin", email: "scope-admin@example.test", role: "admin", departmentId: departmentA, active: 1 },
    { name: "Scope manager A", username: "scope-manager-a", email: "scope-manager-a@example.test", role: "manager", departmentId: departmentA, active: 1 },
    { name: "Scope staff A", username: "scope-staff-a", email: "scope-staff-a@example.test", role: "staff", departmentId: departmentA, active: 1 },
    { name: "Scope manager B", username: "scope-manager-b", email: "scope-manager-b@example.test", role: "manager", departmentId: departmentB, active: 1 },
    { name: "Scope staff B", username: "scope-staff-b", email: "scope-staff-b@example.test", role: "staff", departmentId: departmentB, active: 1 },
  ];
  [admin, managerA, staffA, managerB, staffB] = await db.insert(users).values(userValues).returning();

  const values: Array<typeof documents.$inferInsert> = [];
  for (let index = 0; index < 105; index += 1) {
    values.push({
      title: `Scoped A ${index}`,
      docNumber: `SCOPED-A-${index}`,
      docType: "تقرير",
      contentText: `Scoped searchable body ${index}`,
      storageKey: `documents/scope/a-${index}.txt`,
      originalName: `a-${index}.txt`,
      fileName: `a-${index}.txt`,
      mimeType: "text/plain",
      fileSize: 10,
      departmentId: departmentA,
      folderId: folderA,
      uploadedById: staffA.id,
    });
  }
  for (let index = 0; index < 2; index += 1) {
    values.push({
      title: `Scoped OTHER-DEPARTMENT-ONLY ${index}`,
      docNumber: `SCOPED-B-${index}`,
      docType: "تقرير",
      contentText: "Scoped other department body",
      storageKey: `documents/scope/b-${index}.txt`,
      originalName: `b-${index}.txt`,
      fileName: `b-${index}.txt`,
      mimeType: "text/plain",
      fileSize: 10,
      departmentId: departmentB,
      folderId: folderB,
      uploadedById: staffB.id,
    });
  }
  values.push(
    {
      title: "Scoped CONFIDENTIAL-ONLY",
      docNumber: "SCOPED-CONFIDENTIAL",
      docType: "تقرير",
      contentText: "Scoped confidential body",
      storageKey: "documents/scope/confidential.txt",
      originalName: "confidential.txt",
      fileName: "confidential.txt",
      mimeType: "text/plain",
      fileSize: 10,
      confidential: 1,
      departmentId: departmentA,
      folderId: folderA,
      uploadedById: staffA.id,
    },
    {
      title: "Scoped DELETED-ONLY",
      docNumber: "SCOPED-DELETED",
      docType: "تقرير",
      contentText: "Scoped deleted body",
      storageKey: "documents/scope/deleted.txt",
      originalName: "deleted.txt",
      fileName: "deleted.txt",
      mimeType: "text/plain",
      fileSize: 10,
      departmentId: departmentA,
      folderId: folderA,
      uploadedById: staffA.id,
      deletedAt: new Date().toISOString(),
    },
    {
      title: "Scoped MANAGER-OWN-UPLOAD",
      docNumber: "SCOPED-MANAGER-OWN",
      docType: "تقرير",
      contentText: "Scoped manager upload body",
      storageKey: "documents/scope/manager-own.txt",
      originalName: "manager-own.txt",
      fileName: "manager-own.txt",
      mimeType: "text/plain",
      fileSize: 10,
      departmentId: departmentB,
      folderId: folderB,
      uploadedById: managerA.id,
    },
  );

  for (let offset = 0; offset < values.length; offset += 20) {
    const chunk = values.slice(offset, offset + 20);
    const inserted = await db.insert(documents).values(chunk).returning({
      id: documents.id,
      title: documents.title,
      departmentId: documents.departmentId,
      confidential: documents.confidential,
      deletedAt: documents.deletedAt,
      uploadedById: documents.uploadedById,
    });
    for (const doc of inserted) {
      fixtureDocuments.push({
        id: doc.id,
        title: doc.title,
        departmentId: doc.departmentId ?? -1,
        confidential: doc.confidential === 1,
        deleted: doc.deletedAt !== null,
        managerOwnUpload: doc.uploadedById === managerA.id && doc.departmentId === departmentB,
      });
    }
  }

  const approvalValues: Array<typeof approvalRequests.$inferInsert> = fixtureDocuments.map((doc) => ({
    documentId: doc.id,
    requestedById: doc.managerOwnUpload
      ? managerA.id
      : doc.departmentId === departmentA ? staffA.id : staffB.id,
    assignedToId: admin.id,
    status: "pending",
  }));
  for (let offset = 0; offset < approvalValues.length; offset += 20) {
    const chunk = approvalValues.slice(offset, offset + 20);
    const inserted = await db.insert(approvalRequests).values(chunk).returning({ id: approvalRequests.id });
    inserted.forEach((request, index) => approvalIds.set(chunk[index].documentId, request.id));
  }

  const auditValues = Array.from({ length: 105 }, (_, index) => ({
    userId: admin.id,
    userName: admin.name,
    action: "document.view",
    details: `scope-audit-${index}`,
  }));
  for (let offset = 0; offset < auditValues.length; offset += 25) {
    const inserted = await db.insert(auditLogs).values(auditValues.slice(offset, offset + 25)).returning({ id: auditLogs.id });
    auditIds.push(...inserted.map((entry) => entry.id));
  }
});

afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe("authorized server pagination", () => {
  it("reaches every live document without a hidden cap or cross-department leakage", async () => {
    const first = await readDocumentPage(admin, 1);
    const second = await readDocumentPage(admin, 2);
    expect(first.pagination).toEqual({ page: 1, pageSize: 100, total: 109, totalPages: 2 });
    expect(second.pagination.page).toBe(2);
    const adminRows = [...first.rows, ...second.rows];
    expect(sortedIds(adminRows)).toEqual(sortedIds(liveDocuments()));
    expect(new Set(adminRows.map((row) => row.id)).size).toBe(109);
    expect(adminRows.some((row) => row.title.includes("DELETED-ONLY"))).toBe(false);

    const managerFirst = await readDocumentPage(managerA, 1);
    const managerSecond = await readDocumentPage(managerA, 2);
    const managerRows = [...managerFirst.rows, ...managerSecond.rows];
    const managerExpected = liveDocuments().filter((doc) => doc.departmentId === departmentA || doc.managerOwnUpload);
    expect(managerFirst.pagination.total).toBe(107);
    expect(sortedIds(managerRows)).toEqual(sortedIds(managerExpected));
    expect(managerRows.some((row) => row.title.includes("OTHER-DEPARTMENT-ONLY"))).toBe(false);
    expect(managerRows.some((row) => row.title.includes("MANAGER-OWN-UPLOAD"))).toBe(true);

    const staffFirst = await readDocumentPage(staffA, 1);
    const staffSecond = await readDocumentPage(staffA, 2);
    const staffRows = [...staffFirst.rows, ...staffSecond.rows];
    expect(staffFirst.pagination.total).toBe(105);
    expect(staffRows).toHaveLength(105);
    expect(staffRows.some((row) => row.title.includes("CONFIDENTIAL-ONLY"))).toBe(false);
    expect(staffRows.some((row) => row.title.includes("DELETED-ONLY"))).toBe(false);
    expect(staffRows.every((row) => fixtureDocuments.find((doc) => doc.id === row.id)?.departmentId === departmentA)).toBe(true);
  });

  it("paginates approvals and audit history with the same scope and exact totals", async () => {
    const approvalFirst = await readApprovalPage(admin, 1);
    const approvalSecond = await readApprovalPage(admin, 2);
    expect(approvalFirst.pagination).toEqual({ page: 1, pageSize: 100, total: 109, totalPages: 2 });
    const approvals = [...approvalFirst.client.requests, ...approvalSecond.client.requests];
    const expectedApprovalIds = liveDocuments().map((doc) => approvalIds.get(doc.id)!).sort((a, b) => a - b);
    expect(sortedIds(approvals)).toEqual(expectedApprovalIds);
    expect(approvals.some((request) => request.docTitle.includes("DELETED-ONLY"))).toBe(false);

    const managerApprovals = await readApprovalPage(managerA, 1);
    const managerApprovalsSecond = await readApprovalPage(managerA, 2);
    const managerRows = [...managerApprovals.client.requests, ...managerApprovalsSecond.client.requests];
    expect(managerApprovals.pagination.total).toBe(107);
    expect(managerRows).toHaveLength(107);
    expect(managerRows.some((request) => request.docTitle.includes("OTHER-DEPARTMENT-ONLY"))).toBe(false);

    const staffApprovals = await readApprovalPage(staffA, 1);
    const staffApprovalsSecond = await readApprovalPage(staffA, 2);
    const staffRows = [...staffApprovals.client.requests, ...staffApprovalsSecond.client.requests];
    expect(staffApprovals.pagination.total).toBe(105);
    expect(staffRows).toHaveLength(105);
    expect(staffRows.some((request) => request.docTitle.includes("CONFIDENTIAL-ONLY"))).toBe(false);

    const auditFirst = await readAuditPage(1);
    const auditSecond = await readAuditPage(2);
    expect(auditFirst.pagination).toEqual({ page: 1, pageSize: 100, total: 105, totalPages: 2 });
    expect(sortedIds([...auditFirst.client.rows, ...auditSecond.client.rows])).toEqual([...auditIds].sort((a, b) => a - b));
  });
});

describe("scoped aggregates, exports and persistent FTS search", () => {
  it("uses authorized live rows in analytics, folders and departments", async () => {
    state.user = staffA;
    const { default: AnalyticsPage } = await import("@/app/analytics/page");
    const staffAnalytics = await AnalyticsPage();
    const kpis = findProps<{ total: number; storage: number }>(
      staffAnalytics,
      (candidate) => typeof candidate.total === "number" && typeof candidate.storage === "number",
    );
    const distribution = findProps<{ byDept: Array<{ name: string; c: number }> }>(
      staffAnalytics,
      (candidate) => Array.isArray(candidate.byDept),
    );
    expect(kpis).toMatchObject({ total: 105, storage: 1050 });
    expect(distribution?.byDept).toEqual([{ name: "Scope A", color: expect.any(String), c: 105 }]);

    const { default: FoldersPage } = await import("@/app/folders/page");
    const staffFolders = await FoldersPage();
    const folderTree = findProps<{ folders: Array<{ id: number; docCount: number }> }>(
      staffFolders,
      (candidate) => Array.isArray(candidate.folders),
    );
    expect(folderTree?.folders).toEqual([{ id: folderA, name: "Scope folder A", parentId: null, deptName: "Scope A", deptColor: expect.any(String), docCount: 105 }]);

    const { default: DepartmentsPage } = await import("@/app/departments/page");
    const staffDepartments = await DepartmentsPage();
    const departmentGrid = findProps<{ rows: Array<{ id: number; docs: number }> }>(
      staffDepartments,
      (candidate) => Array.isArray(candidate.rows),
    );
    expect(departmentGrid?.rows).toHaveLength(1);
    expect(departmentGrid?.rows[0]).toMatchObject({ id: departmentA, docs: 105 });

    state.user = managerA;
    const managerAnalytics = await AnalyticsPage();
    const managerKpis = findProps<{ total: number }>(
      managerAnalytics,
      (candidate) => typeof candidate.total === "number" && typeof candidate.storage === "number",
    );
    const managerDistribution = findProps<{ byDept: Array<{ name: string; c: number }> }>(
      managerAnalytics,
      (candidate) => Array.isArray(candidate.byDept),
    );
    expect(managerKpis?.total).toBe(107);
    expect(managerDistribution?.byDept).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "Scope A", c: 106 }),
      expect.objectContaining({ name: "Scope B", c: 1 }),
    ]));
  });

  it("applies the current user scope to every CSV aggregate", async () => {
    const documentsCsv = await exportReport(managerA, "documents");
    expect(documentsCsv.response.status).toBe(200);
    expect(documentsCsv.text).toContain("CONFIDENTIAL-ONLY");
    expect(documentsCsv.text).toContain("MANAGER-OWN-UPLOAD");
    expect(documentsCsv.text).not.toContain("OTHER-DEPARTMENT-ONLY");
    expect(documentsCsv.text).not.toContain("DELETED-ONLY");

    const departmentsCsv = await exportReport(managerA, "depts");
    expect(departmentsCsv.text).toContain("Scope A,106,1060");
    expect(departmentsCsv.text).toContain("Scope B,1,10");
    const statusCsv = await exportReport(managerA, "status");
    expect(statusCsv.text).toContain("نشط,107,1070");
    const typesCsv = await exportReport(managerA, "types");
    expect(typesCsv.text).toContain("تقرير,107,1070");
    const foldersCsv = await exportReport(managerA, "folders");
    expect(foldersCsv.text).toContain("Scope folder A,Scope A,106,1060");
    expect(foldersCsv.text).toContain("Scope folder B,Scope B,1,10");
    const usersCsv = await exportReport(managerA, "users");
    expect(usersCsv.text).toContain("scope-staff-a@example.test");
    expect(usersCsv.text).toContain("scope-manager-a@example.test");
    expect(usersCsv.text).not.toContain("scope-staff-b@example.test");

    const forbidden = await exportReport(staffA, "documents");
    expect(forbidden.response.status).toBe(403);
  });

  it("uses persistent FTS with complete pagination, bounded input and no OCR payload", async () => {
    const first = await search(admin, 1);
    const second = await search(admin, 2);
    expect(first.response.status).toBe(200);
    expect(first.body).toMatchObject({ total: 109, page: 1, pageSize: 100, totalPages: 2 });
    const results = [...first.body.results, ...second.body.results];
    expect(sortedIds(results)).toEqual(sortedIds(liveDocuments()));
    expect(results[0]).not.toHaveProperty("contentText");
    expect(results[0]).not.toHaveProperty("ocrText");
    expect(results[0]).not.toHaveProperty("description");
    expect(results[0]).not.toHaveProperty("storageKey");

    const staff = await search(staffA, 1);
    const staffSecond = await search(staffA, 2);
    expect(staff.body.total).toBe(105);
    const staffResults = [...staff.body.results, ...staffSecond.body.results];
    expect(staffResults).toHaveLength(105);
    expect(staffResults.some((row: { title: string }) => row.title.includes("CONFIDENTIAL-ONLY"))).toBe(false);
    expect(staffResults.some((row: { title: string }) => row.title.includes("OTHER-DEPARTMENT-ONLY"))).toBe(false);

    const otherManager = await search(managerB, 1);
    expect(otherManager.body.total).toBe(3);
    expect(otherManager.body.results.every((row: { deptName: string }) => row.deptName === "Scope B")).toBe(true);

    const oversizedPage = await search(admin, 1, 101);
    expect(oversizedPage.response.status).toBe(400);
  });

  it("keeps settings admin-only", async () => {
    state.user = managerA;
    const { default: SettingsPage } = await import("@/app/settings/page");
    await expect(SettingsPage()).rejects.toThrow();
  });
});
