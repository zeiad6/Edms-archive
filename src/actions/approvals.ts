"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { approvalRequests, auditLogs, documents, notifications, users } from "@/db/schema";
import { and, eq, isNull, sql } from "drizzle-orm";
import { getCurrentUser, canAccessDocument } from "@/lib/server";
import { can, checkPermission } from "@/lib/permissions";

export async function submitForApproval(formData: FormData) {
  const user = await getCurrentUser();
  if (!user || !user.active) throw new Error("يجب تسجيل الدخول");

  const documentId = Number(formData.get("documentId"));
  const assignedToId = Number(formData.get("assignedToId"));
  const comment = String(formData.get("comment") || "").trim();
  if (!Number.isInteger(documentId) || documentId <= 0 || !Number.isInteger(assignedToId) || assignedToId <= 0) {
    throw new Error("الرجاء اختيار المستخدم المسؤول عن الموافقة");
  }

  const now = new Date().toISOString();
  const requestId = await db.transaction(async (tx) => {
    const [doc] = await tx.select().from(documents).where(eq(documents.id, documentId)).limit(1);
    if (!doc || doc.deletedAt) throw new Error("المستند غير موجود");
    if (!canAccessDocument(user, doc)) throw new Error("لا تملك صلاحية الوصول لهذا المستند");
    if (!can(user, "approvals.manage") && doc.uploadedById !== user.id) {
      throw new Error("يمكن لرافع المستند أو مسؤول الموافقات فقط إرساله للموافقة");
    }

    const [assignee] = await tx
      .select({ id: users.id, role: users.role, active: users.active })
      .from(users)
      .where(eq(users.id, assignedToId))
      .limit(1);
    if (!assignee) throw new Error("المستخدم المسؤول عن الموافقة غير موجود");
    if (!assignee.active) throw new Error("المستخدم المسؤول عن الموافقة غير نشط");
    if (assignee.role !== "admin" && assignee.role !== "manager") {
      throw new Error("المستخدم غير مؤهل للموافقة");
    }

    // INSERT ... SELECT ... WHERE NOT EXISTS is an atomic admission gate even
    // on legacy databases that have no partial unique index for pending rows.
    const inserted = await tx.all<{ id: number }>(sql`
      INSERT INTO approval_requests
        (document_id, requested_by_id, assigned_to_id, status, comment, created_at, updated_at)
      SELECT ${documentId}, ${user.id}, ${assignedToId}, 'pending',
        ${comment || "يرجى الموافقة على هذا المستند"}, ${now}, ${now}
      WHERE NOT EXISTS (
        SELECT 1 FROM approval_requests
        WHERE document_id = ${documentId} AND status = 'pending'
      )
      RETURNING id
    `);
    const request = inserted[0];
    if (!request) throw new Error("يوجد طلب موافقة معلق لهذا المستند بالفعل");

    const [live] = await tx
      .update(documents)
      .set({ status: "pending_review", updatedAt: now })
      .where(and(eq(documents.id, documentId), isNull(documents.deletedAt)))
      .returning({ id: documents.id });
    if (!live) throw new Error("المستند غير موجود");

    await tx.insert(auditLogs).values({
      userId: user.id,
      userName: user.name,
      action: "approval.submit",
      entityType: "document",
      entityId: documentId,
      details: "إرسال المستند للموافقة",
    });
    await tx.insert(notifications).values({
      userId: assignedToId,
      type: "approval_requested",
      title: "طلب موافقة جديد",
      message: `طلب منك ${user.name} الموافقة على المستند: ${doc.title}`,
      documentId,
      referenceId: request.id,
      createdAt: now,
    });
    return request.id;
  });

  revalidatePath("/documents");
  revalidatePath(`/documents/${documentId}`);
  revalidatePath("/approvals");
  return { ok: true as const, requestId };
}

async function decideApproval(formData: FormData, decision: "approved" | "rejected"): Promise<any> {
  const rawUser = await getCurrentUser();
  const perm = checkPermission(rawUser, "approvals.manage");
  if (!perm.ok) return perm;
  const user = perm.user;

  const requestId = Number(formData.get("requestId"));
  const responseNote = String(formData.get("responseNote") || "").trim();
  if (!Number.isInteger(requestId) || requestId <= 0) throw new Error("طلب الموافقة غير موجود");
  if (decision === "rejected" && !responseNote) throw new Error("يرجى كتابة سبب الرفض");

  const now = new Date().toISOString();
  const documentId = await db.transaction(async (tx) => {
    const [req] = await tx
      .select()
      .from(approvalRequests)
      .where(eq(approvalRequests.id, requestId))
      .limit(1);
    if (!req) throw new Error("طلب الموافقة غير موجود");
    if (user.role !== "admin" && req.assignedToId !== user.id) {
      throw new Error(
        decision === "approved"
          ? "هذا الطلب موكَل إلى مستخدم آخر — لا يمكنك اعتماده"
          : "هذا الطلب موكَل إلى مستخدم آخر — لا يمكنك رفضه",
      );
    }

    const [doc] = await tx.select().from(documents).where(eq(documents.id, req.documentId)).limit(1);
    if (!doc || doc.deletedAt) throw new Error("المستند غير موجود");

    // The status predicate is the compare-and-swap. All resulting document,
    // audit and notification writes commit or roll back with this claim.
    const claimed = await tx
      .update(approvalRequests)
      .set({
        status: decision,
        responseNote: responseNote || null,
        respondedAt: now,
        updatedAt: now,
      })
      .where(and(eq(approvalRequests.id, requestId), eq(approvalRequests.status, "pending")))
      .returning({ id: approvalRequests.id });
    if (claimed.length === 0) throw new Error("تمت المعالجة بالفعل");

    await tx
      .update(documents)
      .set({ status: decision === "approved" ? "active" : "draft", updatedAt: now })
      .where(
        and(
          eq(documents.id, req.documentId),
          eq(documents.status, "pending_review"),
          isNull(documents.deletedAt),
        ),
      );

    await tx.insert(auditLogs).values({
      userId: user.id,
      userName: user.name,
      action: decision === "approved" ? "approval.approve" : "approval.reject",
      entityType: "document",
      entityId: req.documentId,
      details: responseNote
        ? `${decision === "approved" ? "تمت الموافقة على المستند مع ملاحظة" : "تم رفض المستند"}: ${responseNote.slice(0, 100)}`
        : decision === "approved"
          ? "تمت الموافقة على المستند"
          : "تم رفض المستند",
    });
    await tx.insert(notifications).values({
      userId: req.requestedById,
      type: decision === "approved" ? "approval_approved" : "approval_rejected",
      title: decision === "approved" ? "تمت الموافقة على المستند" : "تم رفض المستند",
      message:
        decision === "approved"
          ? `وافق ${user.name} على المستند: ${doc.title}`
          : `رفض ${user.name} المستند "${doc.title}"، السبب: ${responseNote.slice(0, 80)}`,
      documentId: req.documentId,
      referenceId: req.id,
      createdAt: now,
    });
    return req.documentId;
  });

  revalidatePath("/documents");
  revalidatePath("/approvals");
  revalidatePath(`/documents/${documentId}`);
}

export async function approveDocument(formData: FormData): Promise<any> {
  return decideApproval(formData, "approved");
}

export async function rejectDocument(formData: FormData): Promise<any> {
  return decideApproval(formData, "rejected");
}
