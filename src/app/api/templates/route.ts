import { NextRequest, NextResponse } from "next/server";
import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { auditLogs, departments, documentTemplates, folders } from "@/db/schema";
import { getCurrentUser } from "@/lib/server";
import { can } from "@/lib/permissions";
import {
  validateTemplateForm,
  type TemplateStatus,
} from "@/components/templates/template-types";

export const dynamic = "force-dynamic";

type ExistingTemplate = typeof documentTemplates.$inferSelect;
type Body = Record<string, unknown>;

class TemplateInputError extends Error {}

const JSON_HEADERS = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
};

async function readBody(request: NextRequest): Promise<Body> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    throw new TemplateInputError("الرجاء إرسال البيانات بصيغة JSON");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new TemplateInputError("بيانات القالب غير صالحة");
  }
  return body as Body;
}

function readString(body: Body, key: string, fallback: string, nullable = true): string {
  const value = body[key];
  if (value === undefined) return fallback;
  if (value === null && nullable) return "";
  if (typeof value !== "string") throw new TemplateInputError("بيانات القالب غير صالحة");
  return value;
}

function readOptionalId(
  value: unknown,
  fallback: number | null,
  message = "معرف القسم أو المجلد غير صالح",
): number | null {
  if (value === undefined) return fallback;
  if (value === null || value === "") return null;
  const validString = typeof value === "string" && /^[1-9]\d*$/.test(value);
  if (typeof value !== "number" && !validString) {
    throw new TemplateInputError(message);
  }
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id < 1) {
    throw new TemplateInputError(message);
  }
  return id;
}

function readSortOrder(value: unknown, fallback: number): number {
  if (value === undefined) return fallback;
  const validString = typeof value === "string" && /^\d+$/.test(value);
  if (typeof value !== "number" && !validString) {
    throw new TemplateInputError("ترتيب القالب غير صالح");
  }
  const sortOrder = Number(value);
  if (!Number.isSafeInteger(sortOrder) || sortOrder < 0 || sortOrder > 1_000_000) {
    throw new TemplateInputError("ترتيب القالب غير صالح");
  }
  return sortOrder;
}

function normalizeTemplate(body: Body, existing?: ExistingTemplate) {
  const form = {
    name: readString(body, "name", existing?.name ?? "", false),
    description: readString(body, "description", existing?.description ?? ""),
    titlePattern: readString(body, "titlePattern", existing?.titlePattern ?? "{{title}}", false),
    departmentId: "",
    folderId: "",
    docType: readString(body, "docType", existing?.docType ?? ""),
    defaultTags: readString(body, "defaultTags", existing?.defaultTags ?? ""),
    status: readString(body, "status", existing?.status ?? "active", false),
  };
  const departmentId = readOptionalId(body.departmentId, existing?.departmentId ?? null);
  const folderId = readOptionalId(body.folderId, existing?.folderId ?? null);
  form.departmentId = departmentId?.toString() ?? "";
  form.folderId = folderId?.toString() ?? "";

  const validationError = validateTemplateForm(form);
  if (validationError) throw new TemplateInputError(validationError);

  return {
    name: form.name.trim(),
    description: form.description.trim() || null,
    titlePattern: form.titlePattern.trim(),
    departmentId,
    folderId,
    docType: form.docType.trim() || null,
    defaultTags: form.defaultTags.trim() || null,
    status: form.status as TemplateStatus,
    sortOrder: readSortOrder(body.sortOrder, existing?.sortOrder ?? 0),
  };
}

async function validateRelations(departmentId: number | null, folderId: number | null) {
  if (departmentId !== null) {
    const [department] = await db
      .select({ id: departments.id })
      .from(departments)
      .where(eq(departments.id, departmentId))
      .limit(1);
    if (!department) throw new TemplateInputError("القسم المحدد غير موجود");
  }
  if (folderId !== null) {
    const [folder] = await db
      .select({ id: folders.id, departmentId: folders.departmentId })
      .from(folders)
      .where(eq(folders.id, folderId))
      .limit(1);
    if (!folder) throw new TemplateInputError("المجلد المحدد غير موجود");
    if (folder.departmentId !== null && folder.departmentId !== departmentId) {
      throw new TemplateInputError("المجلد لا ينتمي إلى القسم المحدد");
    }
  }
}

function mutationError(error: unknown, fallback: string) {
  if (error instanceof TemplateInputError) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }
  console.error("[templates] mutation failed:", error);
  return NextResponse.json({ error: fallback }, { status: 500 });
}

/** GET /api/templates — active templates by default; managers may request every lifecycle state. */
export async function GET(request: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "غير مصرح" }, { status: 401 });

  const includeAll = new URL(request.url).searchParams.get("all") === "1";
  if (includeAll && !can(user, "templates.manage")) {
    return NextResponse.json({ error: "غير مصرح" }, { status: 403 });
  }

  const query = db.select().from(documentTemplates);
  const all = includeAll
    ? await query.orderBy(asc(documentTemplates.sortOrder), asc(documentTemplates.name))
    : await query
      .where(eq(documentTemplates.status, "active"))
      .orderBy(asc(documentTemplates.sortOrder), asc(documentTemplates.name));
  return NextResponse.json(all, { headers: JSON_HEADERS });
}

/** POST /api/templates — create a draft, active or archived template. */
export async function POST(request: NextRequest) {
  const user = await getCurrentUser();
  if (!user || !can(user, "templates.manage")) {
    return NextResponse.json({ error: "غير مصرح" }, { status: 403 });
  }

  try {
    const values = normalizeTemplate(await readBody(request));
    await validateRelations(values.departmentId, values.folderId);
    const inserted = await db.transaction(async (tx) => {
      const [template] = await tx
        .insert(documentTemplates)
        .values({ ...values, createdById: user.id })
        .returning();
      if (!template) throw new Error("Template insert returned no row");
      await tx.insert(auditLogs).values({
        userId: user.id,
        userName: user.name,
        action: "template.create",
        entityType: "template",
        entityId: template.id,
        details: `إنشاء القالب "${template.name}" بالحالة ${template.status}`,
      });
      return template;
    });
    return NextResponse.json(inserted, { status: 201 });
  } catch (error) {
    return mutationError(error, "فشل إنشاء القالب");
  }
}

/** PUT /api/templates — update metadata or move between draft/active/archived. */
export async function PUT(request: NextRequest) {
  const user = await getCurrentUser();
  if (!user || !can(user, "templates.manage")) {
    return NextResponse.json({ error: "غير مصرح" }, { status: 403 });
  }

  try {
    const body = await readBody(request);
    const id = readOptionalId(body.id, null, "معرف القالب غير صالح");
    if (id === null) throw new TemplateInputError("معرف القالب مطلوب");
    const [existing] = await db
      .select()
      .from(documentTemplates)
      .where(eq(documentTemplates.id, id))
      .limit(1);
    if (!existing) return NextResponse.json({ error: "القالب غير موجود" }, { status: 404 });

    const values = normalizeTemplate(body, existing);
    await validateRelations(values.departmentId, values.folderId);
    const updated = await db.transaction(async (tx) => {
      const [template] = await tx
        .update(documentTemplates)
        .set({ ...values, updatedAt: new Date().toISOString() })
        .where(eq(documentTemplates.id, id))
        .returning();
      if (!template) throw new Error("Template update returned no row");
      await tx.insert(auditLogs).values({
        userId: user.id,
        userName: user.name,
        action: "template.update",
        entityType: "template",
        entityId: id,
        details: `تحديث القالب "${template.name}"؛ الحالة: ${existing.status} ← ${template.status}`,
      });
      return template;
    });
    return NextResponse.json(updated);
  } catch (error) {
    return mutationError(error, "فشل تحديث القالب");
  }
}

/** DELETE /api/templates — permanently delete and audit a template. */
export async function DELETE(request: NextRequest) {
  const user = await getCurrentUser();
  if (!user || !can(user, "templates.manage")) {
    return NextResponse.json({ error: "غير مصرح" }, { status: 403 });
  }

  try {
    const id = readOptionalId(
      new URL(request.url).searchParams.get("id"),
      null,
      "معرف القالب غير صالح",
    );
    if (id === null) throw new TemplateInputError("معرف القالب مطلوب");
    const [existing] = await db
      .select()
      .from(documentTemplates)
      .where(eq(documentTemplates.id, id))
      .limit(1);
    if (!existing) return NextResponse.json({ error: "القالب غير موجود" }, { status: 404 });

    await db.transaction(async (tx) => {
      await tx.delete(documentTemplates).where(eq(documentTemplates.id, id));
      await tx.insert(auditLogs).values({
        userId: user.id,
        userName: user.name,
        action: "template.delete",
        entityType: "template",
        entityId: id,
        details: `حذف القالب "${existing.name}" نهائياً`,
      });
    });
    return NextResponse.json({ success: true });
  } catch (error) {
    return mutationError(error, "فشل حذف القالب");
  }
}
