import { db } from "@/db";
import { documents, departments, users, type User } from "@/db/schema";
import { and, desc, eq, isNull, or, sql } from "drizzle-orm";

/* ── Types (shared with src/app/reports/reports-client.tsx) ── */

export interface DeptRow {
  deptId: number | null;
  deptName: string | null;
  deptColor: string | null;
  count: number;
  size: number;
}

export interface TypeRow {
  type: string;
  count: number;
  size: number;
}

export interface UserRow {
  userId: number;
  userName: string | null;
  userColor: string | null;
  count: number;
  size: number;
}

export interface MonthlyRow {
  month: string;
  count: number;
}

export interface StatusRow {
  status: string | null;
  count: number;
}

export interface ReportsData {
  totalDocs: number;
  totalSize: number;
  docsByDept: DeptRow[];
  docsByUser: UserRow[];
  byType: TypeRow[];
  byStatus: StatusRow[];
  monthly: MonthlyRow[];
}

/* ── Data layer ────────────────────────────────────────────── */

/**
 * Build live-document aggregates. Passing the current user applies the same
 * department/uploader/confidentiality scope as document access checks.
 *
 * The no-arg form remains for backwards-compatible administrative callers and
 * is live-only. The reports page must pass its current user once that page is
 * in the owned change set; until then manager-facing page integration is a
 * documented follow-up rather than an implicit claim of RBAC filtering.
 */
export async function getReportsData(user?: User | null): Promise<ReportsData> {
  const conditions = [isNull(documents.deletedAt)];
  if (user && user.role !== "admin") {
    const ownDepartment = user.departmentId === null
      ? isNull(documents.departmentId)
      : eq(documents.departmentId, user.departmentId);
    conditions.push(or(ownDepartment, eq(documents.uploadedById, user.id))!);
    if (user.role === "staff") conditions.push(eq(documents.confidential, 0));
  }
  const visibility = and(...conditions);

  const [totalRows, totalSizeRows, docsByDept, docsByUser, byType, byStatus, monthly] = await Promise.all([
    db.select({ count: sql<number>`count(*)` }).from(documents).where(visibility),
    db
      .select({ total: sql<number>`coalesce(sum(file_size),0)` })
      .from(documents)
      .where(visibility),
    db
      .select({
        deptId: departments.id,
        deptName: departments.name,
        deptColor: departments.color,
        count: sql<number>`count(*)`,
        size: sql<number>`coalesce(sum(${documents.fileSize}),0)`,
      })
      .from(documents)
      .leftJoin(departments, eq(documents.departmentId, departments.id))
      .where(visibility)
      .groupBy(documents.departmentId)
      .orderBy(desc(sql`count(*)`)),
    db
      .select({
        userId: users.id,
        userName: users.name,
        userColor: users.avatarColor,
        count: sql<number>`count(*)`,
        size: sql<number>`coalesce(sum(${documents.fileSize}),0)`,
      })
      .from(documents)
      .leftJoin(users, eq(documents.uploadedById, users.id))
      .where(visibility)
      .groupBy(documents.uploadedById)
      .orderBy(desc(sql`count(*)`))
      .limit(20),
    db
      .select({
        type: documents.docType,
        count: sql<number>`count(*)`,
        size: sql<number>`coalesce(sum(${documents.fileSize}),0)`,
      })
      .from(documents)
      .where(and(visibility, sql`${documents.docType} IS NOT NULL`))
      .groupBy(documents.docType)
      .orderBy(desc(sql`count(*)`)),
    db
      .select({ status: documents.status, count: sql<number>`count(*)` })
      .from(documents)
      .where(and(visibility, sql`${documents.status} IS NOT NULL`))
      .groupBy(documents.status)
      .orderBy(desc(sql`count(*)`)),
    db
      .select({
        month: sql<string>`strftime('%Y-%m', ${documents.createdAt})`,
        count: sql<number>`count(*)`,
      })
      .from(documents)
      .where(visibility)
      .groupBy(sql`strftime('%Y-%m', ${documents.createdAt})`)
      .orderBy(sql`strftime('%Y-%m', ${documents.createdAt})`),
  ]);

  // Convert each aggregate row exactly once. Number(totalRows) would convert
  // the row array itself and produce NaN for every percentage downstream.
  const totalDocs = Number(totalRows[0]?.count ?? 0);
  const totalSize = Number(totalSizeRows[0]?.total ?? 0);
  return {
    totalDocs,
    totalSize,
    docsByDept: docsByDept.map((d) => ({
      deptId: d.deptId,
      deptName: d.deptName,
      deptColor: d.deptColor,
      count: Number(d.count),
      size: Number(d.size),
    })),
    docsByUser: docsByUser.map((u) => ({
      userId: Number(u.userId),
      userName: u.userName,
      userColor: u.userColor,
      count: Number(u.count),
      size: Number(u.size),
    })),
    byType: byType.map((t) => ({
      type: t.type ?? "غير محدد",
      count: Number(t.count),
      size: Number(t.size),
    })),
    byStatus: byStatus.map((s) => ({
      status: s.status,
      count: Number(s.count),
    })),
    monthly: monthly.map((m) => ({
      month: String(m.month),
      count: Number(m.count),
    })),
  };
}
