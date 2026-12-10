import { AlertTriangle } from "lucide-react";
import { db } from "@/db";
import { documents, docTypes } from "@/db/schema";
import { and, asc, desc, eq, isNotNull, isNull, or, sql } from "drizzle-orm";
import { getCurrentUser } from "@/lib/server";
import { can } from "@/lib/permissions";
import { PageHeader } from "@/components/ui";
import TrashClient from "@/components/trash-client";
import { ts } from "@/lib/i18n";
import { getServerLang } from "@/lib/server-lang";

export const dynamic = "force-dynamic";
const TRASH_PAGE_SIZE = 50;

export default async function TrashPage({
  searchParams,
}: {
  searchParams?: Promise<{ page?: string }>;
} = {}) {
  const lang = await getServerLang();
  const user = await getCurrentUser();
  if (!user || !can(user, "trash.view")) {
    return (
      <div className="flex min-h-[60vh] flex-col items-center justify-center gap-3 px-6 text-center">
        <div className="mb-1 flex h-20 w-20 items-center justify-center rounded-3xl bg-rose-500/10 text-rose-600 shadow-card ring-1 ring-inset ring-rose-500/25 dark:text-rose-400">
          <AlertTriangle className="h-10 w-10" />
        </div>
        <h2 className="text-xl font-extrabold tracking-tight text-foreground">{ts(lang, "لا تملك صلاحية الوصول")}</h2>
        <p className="max-w-md text-sm leading-6 text-muted-foreground">{ts(lang, "سلة المحذوفات متاحة فقط للمسؤولين.")}</p>
      </div>
    );
  }

  // Match canAccessDocument for the roles that can open trash. In particular,
  // a manager with a null department can access legacy null-department rows.
  const conditions = [isNotNull(documents.deletedAt)];
  if (user.role !== "admin") {
    const ownDepartment = user.departmentId === null
      ? isNull(documents.departmentId)
      : eq(documents.departmentId, user.departmentId);
    conditions.push(or(ownDepartment, eq(documents.uploadedById, user.id))!);
  }
  const visibility = and(...conditions);
  const [[totals], allDocTypes] = await Promise.all([
    db
      .select({
        count: sql<number>`count(*)`,
        size: sql<number>`coalesce(sum(${documents.fileSize}), 0)`,
      })
      .from(documents)
      .where(visibility),
    db
      .select({ name: docTypes.name })
      .from(docTypes)
      .orderBy(asc(docTypes.sortOrder))
      .then((rows) => rows.map((row) => row.name)),
  ]);

  const totalCount = Number(totals?.count ?? 0);
  const totalSize = Number(totals?.size ?? 0);
  const totalPages = Math.max(1, Math.ceil(totalCount / TRASH_PAGE_SIZE));
  const params = await searchParams;
  const requestedPage = Number(params?.page ?? 1);
  const currentPage = Math.min(
    totalPages,
    Number.isInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1,
  );
  const deletedDocs = totalCount === 0 ? [] : await db
    .select({
      id: documents.id,
      title: documents.title,
      docNumber: documents.docNumber,
      docType: documents.docType,
      mimeType: documents.mimeType,
      fileSize: documents.fileSize,
      deletedAt: documents.deletedAt,
      fileName: documents.fileName,
      originalName: documents.originalName,
    })
    .from(documents)
    .where(visibility)
    .orderBy(desc(documents.deletedAt), desc(documents.id))
    .limit(TRASH_PAGE_SIZE)
    .offset((currentPage - 1) * TRASH_PAGE_SIZE);

  return (
    <div className="animate-fadein page-stack">
      <PageHeader
        icon={<AlertTriangle className="h-5 w-5" />}
        title={ts(lang, "سلة المحذوفات")}
        subtitle={ts(lang, "المستندات المحذوفة مؤقتاً — يمكن استعادتها أو حذفها نهائياً.")}
      />
      <TrashClient
        deletedDocs={deletedDocs}
        totalCount={totalCount}
        totalSize={totalSize}
        docTypes={allDocTypes}
        currentPage={currentPage}
        totalPages={totalPages}
        canPurge={can(user, "trash.purge")}
      />
    </div>
  );
}
