// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { User } from "@/db/schema";

const root = mkdtempSync(path.join(tmpdir(), "edms-approvals-workflow-"));
const state = vi.hoisted(() => ({ user: null as User | null, sequence: 0 }));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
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

async function createUser(role: "admin" | "manager" | "staff", departmentId: number | null) {
  state.sequence += 1;
  const { db } = await import("@/db");
  const { users } = await import("@/db/schema");
  const [user] = await db.insert(users).values({
    name: `${role}-${state.sequence}`,
    username: `${role}-${state.sequence}-${Date.now()}`,
    email: `${role}-${state.sequence}-${Date.now()}@example.test`,
    role,
    departmentId,
    active: 1,
  }).returning();
  return user;
}

async function createDocument(uploadedById: number, departmentId: number | null) {
  const { db } = await import("@/db");
  const { documents } = await import("@/db/schema");
  state.sequence += 1;
  const [doc] = await db.insert(documents).values({
    title: `approval-${state.sequence}`,
    storageKey: `documents/2026/01/approval-${state.sequence}.txt`,
    originalName: `approval-${state.sequence}.txt`,
    fileName: `approval-${state.sequence}.txt`,
    mimeType: "text/plain",
    fileSize: 10,
    status: "active",
    departmentId,
    uploadedById,
  }).returning();
  return doc;
}

function submission(documentId: number, assignedToId: number) {
  const form = new FormData();
  form.set("documentId", String(documentId));
  form.set("assignedToId", String(assignedToId));
  return form;
}

function decision(requestId: number, responseNote = "") {
  const form = new FormData();
  form.set("requestId", String(requestId));
  form.set("responseNote", responseNote);
  return form;
}

describe("real approval actions", () => {
  it("enforces uploader/manager authorization, active assignees, and one atomic pending request", async () => {
    const { db } = await import("@/db");
    const { approvalRequests, auditLogs, documents, notifications, users } = await import("@/db/schema");
    const { and, eq } = await import("drizzle-orm");
    const { submitForApproval } = await import("@/actions/approvals");
    const [admin] = await db.select().from(users).where(eq(users.role, "admin")).limit(1);
    const departmentId = admin.departmentId;
    const uploader = await createUser("staff", departmentId);
    const otherStaff = await createUser("staff", departmentId);
    const assignee = await createUser("manager", departmentId);
    const doc = await createDocument(uploader.id, departmentId);

    state.user = otherStaff;
    await expect(submitForApproval(submission(doc.id, assignee.id))).rejects.toThrow(
      "يمكن لرافع المستند أو مسؤول الموافقات فقط",
    );

    await db.update(users).set({ active: 0 }).where(eq(users.id, assignee.id));
    state.user = uploader;
    await expect(submitForApproval(submission(doc.id, assignee.id))).rejects.toThrow("غير نشط");
    await db.update(users).set({ active: 1 }).where(eq(users.id, assignee.id));

    const outcomes = await Promise.allSettled([
      submitForApproval(submission(doc.id, assignee.id)),
      submitForApproval(submission(doc.id, assignee.id)),
    ]);
    expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);

    const requests = await db.select().from(approvalRequests).where(eq(approvalRequests.documentId, doc.id));
    expect(requests).toHaveLength(1);
    expect(requests[0].status).toBe("pending");
    const [updatedDoc] = await db.select().from(documents).where(eq(documents.id, doc.id));
    expect(updatedDoc.status).toBe("pending_review");
    expect(await db.select().from(notifications).where(eq(notifications.referenceId, requests[0].id))).toHaveLength(1);
    expect(await db.select().from(auditLogs).where(and(
      eq(auditLogs.entityId, doc.id),
      eq(auditLogs.action, "approval.submit"),
    ))).toHaveLength(1);

    const managerSubmittedDoc = await createDocument(uploader.id, departmentId);
    state.user = assignee;
    await expect(submitForApproval(submission(managerSubmittedDoc.id, admin.id))).resolves.toMatchObject({ ok: true });
  });

  it("rolls back request, status, audit and notification when notification insertion fails", async () => {
    const { db } = await import("@/db");
    const { approvalRequests, auditLogs, documents, notifications, users } = await import("@/db/schema");
    const { and, eq, sql } = await import("drizzle-orm");
    const { submitForApproval } = await import("@/actions/approvals");
    const [admin] = await db.select().from(users).where(eq(users.role, "admin")).limit(1);
    const uploader = await createUser("staff", admin.departmentId);
    const assignee = await createUser("manager", admin.departmentId);
    const doc = await createDocument(uploader.id, admin.departmentId);
    state.user = uploader;

    await db.run(sql`CREATE TRIGGER fail_approval_notification
      BEFORE INSERT ON notifications BEGIN SELECT RAISE(ABORT, 'injected notification failure'); END`);
    try {
      await expect(submitForApproval(submission(doc.id, assignee.id))).rejects.toThrow();
    } finally {
      await db.run(sql`DROP TRIGGER fail_approval_notification`);
    }

    expect(await db.select().from(approvalRequests).where(eq(approvalRequests.documentId, doc.id))).toHaveLength(0);
    const [unchanged] = await db.select().from(documents).where(eq(documents.id, doc.id));
    expect(unchanged.status).toBe("active");
    expect(await db.select().from(auditLogs).where(and(
      eq(auditLogs.entityId, doc.id),
      eq(auditLogs.action, "approval.submit"),
    ))).toHaveLength(0);
    expect(await db.select().from(notifications).where(eq(notifications.documentId, doc.id))).toHaveLength(0);
  });

  it("compare-and-swaps one real approval and refuses decisions for trashed documents", async () => {
    const { db } = await import("@/db");
    const { approvalRequests, auditLogs, documents, notifications, users } = await import("@/db/schema");
    const { and, eq } = await import("drizzle-orm");
    const { approveDocument } = await import("@/actions/approvals");
    const [admin] = await db.select().from(users).where(eq(users.role, "admin")).limit(1);
    const uploader = await createUser("staff", admin.departmentId);
    const doc = await createDocument(uploader.id, admin.departmentId);
    await db.update(documents).set({ status: "pending_review" }).where(eq(documents.id, doc.id));
    const [request] = await db.insert(approvalRequests).values({
      documentId: doc.id,
      requestedById: uploader.id,
      assignedToId: admin.id,
      status: "pending",
    }).returning();
    state.user = admin;

    const outcomes = await Promise.allSettled([
      approveDocument(decision(request.id)),
      approveDocument(decision(request.id)),
    ]);
    expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
    const [approved] = await db.select().from(approvalRequests).where(eq(approvalRequests.id, request.id));
    expect(approved.status).toBe("approved");
    const [activeDoc] = await db.select().from(documents).where(eq(documents.id, doc.id));
    expect(activeDoc.status).toBe("active");
    expect(await db.select().from(notifications).where(eq(notifications.referenceId, request.id))).toHaveLength(1);
    expect(await db.select().from(auditLogs).where(and(
      eq(auditLogs.entityId, doc.id),
      eq(auditLogs.action, "approval.approve"),
    ))).toHaveLength(1);

    const trashed = await createDocument(uploader.id, admin.departmentId);
    const [trashedRequest] = await db.insert(approvalRequests).values({
      documentId: trashed.id,
      requestedById: uploader.id,
      assignedToId: admin.id,
      status: "pending",
    }).returning();
    await db.update(documents).set({ deletedAt: new Date().toISOString() }).where(eq(documents.id, trashed.id));
    await expect(approveDocument(decision(trashedRequest.id))).rejects.toThrow("المستند غير موجود");
    const [stillPending] = await db.select().from(approvalRequests).where(eq(approvalRequests.id, trashedRequest.id));
    expect(stillPending.status).toBe("pending");
    expect(await db.select().from(notifications).where(eq(notifications.referenceId, trashedRequest.id))).toHaveLength(0);
  });
});
