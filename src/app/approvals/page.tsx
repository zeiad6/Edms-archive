import Link from "next/link";
import { redirect } from "next/navigation";
import { ShieldCheck } from "lucide-react";
import { db } from "@/db";
import { approvalRequests, documents, users } from "@/db/schema";
import { and, desc, eq, isNull, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { documentVisibilityPredicate, getCurrentUser } from "@/lib/server";
import { can } from "@/lib/permissions";
import { ensureSeeded } from "@/lib/seed";
import { PageHeader } from "@/components/ui";
import ApprovalsClient from "@/components/approvals-client";
import { clampPagination } from "@/lib/services/pagination";
import { ts } from "@/lib/i18n";
import { getServerLang } from "@/lib/server-lang";

export const dynamic = "force-dynamic";

export default async function ApprovalsPage({
  searchParams,
}: {
  searchParams?: Promise<{ page?: string; pageSize?: string }>;
} = {}) {
  const lang = await getServerLang();
  await ensureSeeded();
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  const sameDepartment = user.departmentId === null
    ? isNull(documents.departmentId)
    : eq(documents.departmentId, user.departmentId);
  const roleScope = user.role === "admin"
    ? undefined
    : user.role === "manager"
      ? or(sameDepartment, eq(approvalRequests.assignedToId, user.id))
      : eq(approvalRequests.requestedById, user.id);
  const where = and(documentVisibilityPredicate(user), roleScope);

  const requester = alias(users, "requester");
  const assignee = alias(users, "assignee");
  const sp = await searchParams;
  const requested = clampPagination({ page: sp?.page, pageSize: sp?.pageSize });
  const [totalRow] = await db
    .select({ total: sql<number>`count(*)` })
    .from(approvalRequests)
    .innerJoin(documents, eq(approvalRequests.documentId, documents.id))
    .where(where);
  const total = Number(totalRow?.total ?? 0);
  const totalPages = Math.max(1, Math.ceil(total / requested.pageSize));
  const page = Math.min(requested.page, totalPages);
  const pageSize = requested.pageSize;

  const rows = await db
    .select({
      id: approvalRequests.id,
      documentId: approvalRequests.documentId,
      assignedToId: approvalRequests.assignedToId,
      status: approvalRequests.status,
      comment: approvalRequests.comment,
      responseNote: approvalRequests.responseNote,
      createdAt: approvalRequests.createdAt,
      respondedAt: approvalRequests.respondedAt,
      docTitle: documents.title,
      docNumber: documents.docNumber,
      docStatus: documents.status,
      requesterName: requester.name,
      requesterColor: requester.avatarColor,
      requesterTitle: requester.jobTitle,
      assigneeName: assignee.name,
      assigneeColor: assignee.avatarColor,
    })
    .from(approvalRequests)
    .innerJoin(documents, eq(approvalRequests.documentId, documents.id))
    .innerJoin(requester, eq(approvalRequests.requestedById, requester.id))
    .leftJoin(assignee, eq(approvalRequests.assignedToId, assignee.id))
    .where(where)
    .orderBy(desc(approvalRequests.createdAt), desc(approvalRequests.id))
    .limit(pageSize)
    .offset((page - 1) * pageSize);

  const isApprover = can(user, "approvals.manage");
  const isAdmin = user.role === "admin";

  return (
    <div className="animate-fadein page-stack">
      <PageHeader
        title={ts(lang, "الموافقات")}
        subtitle={ts(lang, "إدارة طلبات الموافقة على المستندات")}
        icon={<ShieldCheck className="h-5 w-5" />}
      />
      <p className="text-xs text-muted-foreground">
        {lang === "en"
          ? "Search and status tabs apply to the current server page. Use pagination to reach older requests."
          : "ينطبق البحث وتبويبات الحالة على الصفحة الحالية من الخادم. استخدم ترقيم الصفحات للوصول إلى الطلبات الأقدم."}
      </p>
      <ApprovalsClient
        requests={rows}
        isApprover={isApprover}
        isAdmin={isAdmin}
        currentUserId={user.id}
      />
      <PaginationNav
        path="/approvals"
        page={page}
        pageSize={pageSize}
        total={total}
        totalPages={totalPages}
        lang={lang}
      />
    </div>
  );
}

function PaginationNav({
  path,
  page,
  pageSize,
  total,
  totalPages,
  lang,
}: {
  path: string;
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  lang: string;
}) {
  const href = (nextPage: number, nextSize = pageSize) =>
    `${path}?page=${nextPage}&pageSize=${nextSize}`;
  const sizes = [...new Set([25, 50, 100, pageSize])].sort((a, b) => a - b);

  return (
    <nav
      aria-label={lang === "en" ? "Approval pages" : "صفحات الموافقات"}
      className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-card px-4 py-3 text-xs"
      data-page={page}
      data-page-size={pageSize}
      data-total={total}
      data-total-pages={totalPages}
    >
      <span className="tnum text-muted-foreground">
        {lang === "en"
          ? `Page ${page} of ${totalPages} · ${total} requests · ${pageSize} per page`
          : `الصفحة ${page} من ${totalPages} · ${total} طلب · ${pageSize} في الصفحة`}
      </span>
      <div className="flex flex-wrap items-center gap-2">
        {sizes.map((size) => (
          <Link
            key={size}
            href={href(1, size)}
            aria-current={size === pageSize ? "page" : undefined}
            className={size === pageSize ? "font-bold text-primary" : "text-muted-foreground hover:text-foreground"}
          >
            {size}
          </Link>
        ))}
        {page > 1 ? (
          <Link className="rounded-lg border border-border px-3 py-1.5 font-semibold" href={href(page - 1)}>
            {lang === "en" ? "Previous" : "السابق"}
          </Link>
        ) : <span className="px-3 py-1.5 text-muted-foreground/50">{lang === "en" ? "Previous" : "السابق"}</span>}
        {page < totalPages ? (
          <Link className="rounded-lg border border-border px-3 py-1.5 font-semibold" href={href(page + 1)}>
            {lang === "en" ? "Next" : "التالي"}
          </Link>
        ) : <span className="px-3 py-1.5 text-muted-foreground/50">{lang === "en" ? "Next" : "التالي"}</span>}
      </div>
    </nav>
  );
}
