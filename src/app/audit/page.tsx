import Link from "next/link";
import { History, ShieldCheck } from "lucide-react";
import { notFound } from "next/navigation";
import { db } from "@/db";
import { auditLogs } from "@/db/schema";
import { desc, sql } from "drizzle-orm";
import { PageHeader, Card } from "@/components/ui";
import { AuditGrid, type AuditRow } from "@/components/grids/audit-grid";
import { getCurrentUser } from "@/lib/server";
import { can } from "@/lib/permissions";
import { clampPagination } from "@/lib/services/pagination";
import { ts } from "@/lib/i18n";
import { getServerLang } from "@/lib/server-lang";

export const dynamic = "force-dynamic";

/** Normalize both SQLite CURRENT_TIMESTAMP and seeded ISO timestamps to UTC. */
function parseAuditTime(raw: string): Date {
  if (!raw) return new Date(0);
  const normalized = raw.includes("T") ? raw : `${raw.replace(" ", "T")}Z`;
  const date = new Date(normalized);
  return Number.isNaN(date.getTime()) ? new Date(0) : date;
}

export default async function AuditPage({
  searchParams,
}: {
  searchParams?: Promise<{ page?: string; pageSize?: string }>;
} = {}) {
  const lang = await getServerLang();
  const user = await getCurrentUser();
  if (!user || !can(user, "audit.view")) notFound();

  const sp = await searchParams;
  const requested = clampPagination({ page: sp?.page, pageSize: sp?.pageSize });
  const [totalRow] = await db.select({ total: sql<number>`count(*)` }).from(auditLogs);
  const total = Number(totalRow?.total ?? 0);
  const totalPages = Math.max(1, Math.ceil(total / requested.pageSize));
  const page = Math.min(requested.page, totalPages);
  const pageSize = requested.pageSize;
  const logs = await db
    .select({
      id: auditLogs.id,
      userName: auditLogs.userName,
      action: auditLogs.action,
      details: auditLogs.details,
      createdAt: auditLogs.createdAt,
    })
    .from(auditLogs)
    .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id))
    .limit(pageSize)
    .offset((page - 1) * pageSize);

  const rows: AuditRow[] = logs.map((entry) => ({
    id: entry.id,
    time: parseAuditTime(entry.createdAt),
    user: entry.userName,
    action: entry.action,
    details: entry.details,
  }));

  return (
    <div className="animate-fadein page-stack">
      <PageHeader
        title={ts(lang, "سجل النشاط")}
        subtitle={ts(lang, "تتبّع كامل لجميع العمليات على المستندات والنظام (Audit Trail)")}
        icon={<History className="h-5 w-5" />}
      />

      <Card className="flex items-center gap-3.5 bg-emerald-500/[0.06] p-4 shadow-card sm:p-5">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-emerald-500/10 text-emerald-600 ring-1 ring-inset ring-emerald-500/25 dark:text-emerald-400">
          <ShieldCheck className="h-5 w-5" />
        </span>
        <p className="text-xs leading-6 text-muted-foreground sm:text-[13px]">
          {lang === "en"
            ? "Filters, statistics and grid CSV export below apply to the current server page. Paginate to inspect the complete audit trail."
            : "تنطبق التصفية والإحصاءات وتصدير CSV من الجدول على الصفحة الحالية من الخادم. تنقّل بين الصفحات لمراجعة كامل سجل النشاط."}
        </p>
      </Card>

      <AuditGrid rows={rows} />
      <PaginationNav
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
  page,
  pageSize,
  total,
  totalPages,
  lang,
}: {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  lang: string;
}) {
  const href = (nextPage: number, nextSize = pageSize) =>
    `/audit?page=${nextPage}&pageSize=${nextSize}`;
  const sizes = [...new Set([25, 50, 100, pageSize])].sort((a, b) => a - b);

  return (
    <nav
      aria-label={lang === "en" ? "Audit pages" : "صفحات سجل النشاط"}
      className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-card px-4 py-3 text-xs"
      data-page={page}
      data-page-size={pageSize}
      data-total={total}
      data-total-pages={totalPages}
    >
      <span className="tnum text-muted-foreground">
        {lang === "en"
          ? `Page ${page} of ${totalPages} · ${total} events · ${pageSize} per page`
          : `الصفحة ${page} من ${totalPages} · ${total} حدث · ${pageSize} في الصفحة`}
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
