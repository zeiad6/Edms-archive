import { Files, Search, SlidersHorizontal, X } from "lucide-react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { documents, departments, folders, docTypes } from "@/db/schema";
import { and, asc, desc, eq, isNull, or, sql, type SQL } from "drizzle-orm";
import { documentVisibilityPredicate, getCurrentUser } from "@/lib/server";
import { ensureSeeded } from "@/lib/seed";
import { Card, PageHeader } from "@/components/ui";
import { DocumentsPageClient, CsvExportButton } from "@/components/documents-page-client";
import type { DocRow } from "@/components/grids/documents-grid";
import { STATUS_META, sanitizeLikeQuery } from "@/lib/format";
import { ts } from "@/lib/i18n";
import { getServerLang } from "@/lib/server-lang";
import { clampPagination } from "@/lib/services/pagination";

export const dynamic = "force-dynamic";

type DocStatus = "active" | "pending_review" | "archived" | "draft";
const DOC_STATUSES = new Set<DocStatus>(["active", "pending_review", "archived", "draft"]);

export default async function DocumentsPage({
  searchParams,
}: {
  searchParams: Promise<{
    q?: string;
    status?: string;
    dept?: string;
    type?: string;
    folder?: string;
    confidential?: string;
    page?: string;
    pageSize?: string;
  }>;
}) {
  const lang = await getServerLang();
  await ensureSeeded();
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  const sp = await searchParams;
  const q = (sp.q || "").trim();
  const requestedStatus = sp.status || "";
  const status = DOC_STATUSES.has(requestedStatus as DocStatus) ? requestedStatus as DocStatus : "";
  const parsedDept = Number(sp.dept);
  const dept = Number.isInteger(parsedDept) && parsedDept > 0 ? parsedDept : null;
  const type = (sp.type || "").trim();
  const parsedFolder = Number(sp.folder);
  const folder = Number.isInteger(parsedFolder) && parsedFolder > 0 ? parsedFolder : null;
  const confidential = sp.confidential === "1";
  const requested = clampPagination({ page: sp.page, pageSize: sp.pageSize });
  const visibility = documentVisibilityPredicate(user);

  // These filters define the quick-filter count baseline. Status and the
  // confidential chip are applied afterwards, so their badges describe the
  // complete authorized result set rather than only the loaded page.
  const baseConds: SQL[] = [visibility];
  if (q) {
    const like = sanitizeLikeQuery(q);
    baseConds.push(
      or(
        sql`${documents.title} LIKE ${like} ESCAPE '\\'`,
        sql`${documents.description} LIKE ${like} ESCAPE '\\'`,
        sql`${documents.contentText} LIKE ${like} ESCAPE '\\'`,
        sql`${documents.docNumber} LIKE ${like} ESCAPE '\\'`,
        sql`${documents.docType} LIKE ${like} ESCAPE '\\'`
      )!
    );
  }
  if (dept) baseConds.push(eq(documents.departmentId, dept));
  if (type) baseConds.push(eq(documents.docType, type));
  if (folder) baseConds.push(eq(documents.folderId, folder));

  const conds = [...baseConds];
  if (status) conds.push(eq(documents.status, status));
  if (confidential) conds.push(eq(documents.confidential, 1));

  const [totalRow, quickCountRows] = await Promise.all([
    db
      .select({ total: sql<number>`count(*)` })
      .from(documents)
      .where(and(...conds)),
    db
      .select({
        status: documents.status,
        count: sql<number>`count(*)`,
        confidential: sql<number>`coalesce(sum(${documents.confidential}), 0)`,
      })
      .from(documents)
      .where(and(...baseConds))
      .groupBy(documents.status),
  ]);

  const total = Number(totalRow[0]?.total ?? 0);
  const totalPages = Math.max(1, Math.ceil(total / requested.pageSize));
  const page = Math.min(requested.page, totalPages);
  const pageSize = requested.pageSize;
  const filterCounts = quickCountRows.reduce(
    (counts, row) => {
      const count = Number(row.count);
      counts.all += count;
      if (row.status === "active") counts.active += count;
      else if (row.status === "pending_review") counts.pending += count;
      else if (row.status === "archived") counts.archived += count;
      else if (row.status === "draft") counts.draft += count;
      counts.confidential += Number(row.confidential);
      return counts;
    },
    { all: 0, active: 0, pending: 0, archived: 0, draft: 0, confidential: 0 },
  );

  const ownDepartment = user.departmentId === null
    ? isNull(departments.id)
    : eq(departments.id, user.departmentId);
  const ownFolderDepartment = user.departmentId === null
    ? isNull(folders.departmentId)
    : eq(folders.departmentId, user.departmentId);
  const optionScope = user.role === "admin"
    ? undefined
    : or(ownDepartment, eq(documents.uploadedById, user.id));
  const folderOptionScope = user.role === "admin"
    ? undefined
    : or(ownFolderDepartment, eq(documents.uploadedById, user.id));

  const [raw, allDepts, allFolders, allDocTypes] = await Promise.all([
    db
      .select({
        d: {
          id: documents.id,
          title: documents.title,
          docNumber: documents.docNumber,
          docType: documents.docType,
          status: documents.status,
          confidential: documents.confidential,
          fileSize: documents.fileSize,
          createdAt: documents.createdAt,
        },
        deptName: departments.name,
        deptColor: departments.color,
        docTypeColor: docTypes.color,
      })
      .from(documents)
      .leftJoin(departments, eq(documents.departmentId, departments.id))
      .leftJoin(docTypes, eq(documents.docType, docTypes.name))
      .where(and(...conds))
      .orderBy(desc(documents.createdAt), desc(documents.id))
      .limit(pageSize)
      .offset((page - 1) * pageSize),
    db
      .select({ id: departments.id, name: departments.name })
      .from(departments)
      .leftJoin(documents, and(eq(documents.departmentId, departments.id), visibility))
      .where(optionScope)
      .groupBy(departments.id, departments.name)
      .orderBy(departments.name),
    db
      .select({ id: folders.id, name: folders.name })
      .from(folders)
      .leftJoin(documents, and(eq(documents.folderId, folders.id), visibility))
      .where(folderOptionScope)
      .groupBy(folders.id, folders.name)
      .orderBy(folders.name),
    db.select({ id: docTypes.id, name: docTypes.name }).from(docTypes).orderBy(asc(docTypes.sortOrder)),
  ]);

  const rows: DocRow[] = raw.map((r) => ({
    id: r.d.id,
    title: r.d.title,
    docNumber: r.d.docNumber,
    docType: r.d.docType,
    docTypeColor: r.docTypeColor,
    status: r.d.status,
    departmentName: r.deptName,
    departmentColor: r.deptColor,
    fileSize: r.d.fileSize,
    confidential: r.d.confidential === 1,
    date: typeof r.d.createdAt === "string" ? r.d.createdAt : new Date(r.d.createdAt).toISOString(),
  }));

  const hasFilters = !!(q || status || dept || type || folder || confidential);
  const activeFilter = confidential ? "confidential" : status || "all";

  return (
    <div className="flex min-h-0 flex-1 animate-fadein flex-col gap-5 lg:gap-6">
      <PageHeader
        title={ts(lang, "المستندات")}
        subtitle={ts(lang, "سجل تفاعلي للمستندات — فرز وبحث وتصدير وترقيم صفحات")}
        icon={<Files className="h-5 w-5" />}
      />

      <Card className="shrink-0 p-4 shadow-card sm:p-5">
        <form method="get" action="/documents" className="filter-bar">
          <input type="hidden" name="pageSize" value={pageSize} />
          {confidential && <input type="hidden" name="confidential" value="1" />}
          <div className="relative min-w-[220px] flex-1">
            <Search className="pointer-events-none absolute start-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <input
              name="q"
              defaultValue={q}
              placeholder={ts(lang, "بحث في العنوان أو المحتوى أو الرقم...")}
              className="h-10 w-full rounded-xl border border-border bg-card ps-10 pe-3 text-sm text-foreground shadow-sm outline-none transition-all duration-150 hover:border-primary/30 focus:border-primary/50 focus:ring-2 focus:ring-primary/20"
            />
          </div>
          <Select name="status" value={status} options={[["", "كل الحالات"], ...Object.entries(STATUS_META).map(([k, v]) => [k, v.label] as [string, string])]} />
          <Select name="dept" value={dept ? String(dept) : ""} options={[["", "كل الأقسام"], ...allDepts.map((d) => [String(d.id), d.name] as [string, string])]} />
          <Select name="type" value={type} options={[["", "كل الأنواع"], ...allDocTypes.map((t) => [t.name, t.name] as [string, string])]} />
          <Select name="folder" value={folder ? String(folder) : ""} options={[["", "كل المجلدات"], ...allFolders.map((f) => [String(f.id), f.name] as [string, string])]} />
          <button type="submit" className="inline-flex h-10 items-center gap-2 rounded-xl bg-primary px-5 text-sm font-bold text-primary-foreground shadow-md shadow-primary/25 transition-all duration-150 hover:-translate-y-px hover:bg-primary/90 hover:shadow-lg active:scale-[0.98]">
            <SlidersHorizontal className="h-4 w-4" />{ts(lang, "تصفية")}</button>
          {hasFilters && (
            <Link href="/documents" className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-border bg-card px-4 text-sm font-semibold text-muted-foreground shadow-sm transition hover:bg-muted hover:text-foreground hover:shadow">
              <X className="h-4 w-4" />{ts(lang, "مسح")}</Link>
          )}
          <CsvExportButton />
        </form>
      </Card>

      <DocumentsPageClient
        rows={rows}
        pagination={{ page, pageSize, total, totalPages }}
        filterCounts={filterCounts}
        activeFilter={activeFilter}
      />
    </div>
  );
}

function Select({
  name,
  value,
  options,
}: {
  name: string;
  value: string;
  options: [string, string][];
}) {
  return (
    <select
      name={name}
      defaultValue={value}
      className="h-10 rounded-xl border border-border bg-card px-3.5 text-sm text-foreground shadow-sm outline-none transition-all duration-150 hover:border-primary/30 focus:border-primary/50 focus:ring-2 focus:ring-primary/20"
    >
      {options.map(([v, label]) => (
        <option key={v} value={v}>
          {label}
        </option>
      ))}
    </select>
  );
}
