import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { departments, folders } from "@/db/schema";
import { eq } from "drizzle-orm";
import { getCurrentUser, logAudit } from "@/lib/server";
import { can } from "@/lib/permissions";

export const dynamic = "force-dynamic";

/** GET /api/quick/folder — list all folders */
export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "غير مصرّح" }, { status: 401 });
  const all = await db.select({ id: folders.id, name: folders.name }).from(folders).orderBy(folders.name);
  return NextResponse.json(all, {
    headers: {
      "Cache-Control": "private, max-age=300",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
    },
  });
}

export async function POST(request: NextRequest) {
  const user = await getCurrentUser();
  if (!user || !can(user, "folders.manage")) return NextResponse.json({ error: "غير مصرّح" }, { status: 403 });

  const form = await request.formData();
  const name = String(form.get("name") || "").trim();
  if (!name) return NextResponse.json({ error: "الاسم مطلوب" }, { status: 400 });

  // Only global administrators may choose another department. Managers are
  // pinned to their own department rather than trusting the posted field.
  const rawDept = String(form.get("departmentId") || "").trim();
  const requestedDept = rawDept ? Number(rawDept) : null;
  if (requestedDept !== null && (!Number.isInteger(requestedDept) || requestedDept <= 0)) {
    return NextResponse.json({ error: "قسم غير صالح" }, { status: 400 });
  }
  const canManageAllDepartments = can(user, "documents.update_all");
  if (
    !canManageAllDepartments &&
    requestedDept !== null &&
    requestedDept !== user.departmentId
  ) {
    return NextResponse.json({ error: "لا يمكنك إنشاء مجلد في قسم آخر" }, { status: 403 });
  }
  const deptId = canManageAllDepartments ? requestedDept ?? user.departmentId : user.departmentId;
  if (!deptId || !Number.isInteger(deptId) || deptId <= 0) {
    return NextResponse.json({ error: "القسم مطلوب" }, { status: 400 });
  }
  const dept = await db
    .select({ id: departments.id })
    .from(departments)
    .where(eq(departments.id, deptId))
    .limit(1);
  if (!dept[0]) return NextResponse.json({ error: "القسم غير موجود" }, { status: 400 });

  const [row] = await db.insert(folders).values({ name, departmentId: deptId }).returning({ id: folders.id });
  await logAudit({ userId: user.id, userName: user.name, action: "folder.create", entityType: "folder", entityId: row?.id, details: `إنشاء مجلد: ${name}` });
  return NextResponse.json({ id: row?.id });
}
