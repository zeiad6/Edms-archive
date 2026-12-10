import Link from "next/link";
import { redirect } from "next/navigation";
import { and, desc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { Bell, CheckCheck, Trash2 } from "lucide-react";
import { db } from "@/db";
import { notifications } from "@/db/schema";
import { getCurrentUser } from "@/lib/server";
import { cn } from "@/lib/format";
import { READ_TABS, TYPE_TABS } from "@/lib/notifications";
import { deleteReadNotifications, markAllNotificationsRead } from "@/actions/notifications";
import { NotificationList } from "@/components/notifications/notification-list";
import { NotificationActionForm } from "@/components/notifications/notification-action-form";
import { ts } from "@/lib/i18n";
import { getServerLang } from "@/lib/server-lang";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 100;
type NotificationType = (typeof notifications.$inferSelect)["type"];

function isNotificationType(value: string): value is NotificationType {
  return TYPE_TABS.some((tab) => tab.value === value && value !== "");
}

export default async function NotificationsPage(props: {
  searchParams?: Promise<{ type?: string; read?: string; page?: string }>;
}) {
  const lang = await getServerLang();
  const searchParams = await props.searchParams;
  const rawType = searchParams?.type ?? "";
  const typeFilter = isNotificationType(rawType) ? rawType : "";
  const rawRead = searchParams?.read ?? "";
  const readFilter = rawRead === "read" || rawRead === "unread" ? rawRead : "";
  const parsedPage = Number(searchParams?.page ?? "1");
  const requestedPage = Number.isSafeInteger(parsedPage) && parsedPage > 0 ? parsedPage : 1;

  const user = await getCurrentUser();
  if (!user) redirect("/login");

  const scopedConditions = [eq(notifications.userId, user.id)];
  if (typeFilter) scopedConditions.push(eq(notifications.type, typeFilter));
  const filteredConditions = [...scopedConditions];
  if (readFilter === "unread") filteredConditions.push(isNull(notifications.readAt));
  if (readFilter === "read") filteredConditions.push(isNotNull(notifications.readAt));

  const [[unreadRow], [totalRow], [readRow], [scopedUnreadRow]] = await Promise.all([
    db
      .select({ count: sql<number>`count(*)` })
      .from(notifications)
      .where(and(eq(notifications.userId, user.id), isNull(notifications.readAt))),
    db.select({ count: sql<number>`count(*)` }).from(notifications).where(and(...filteredConditions)),
    db
      .select({ count: sql<number>`count(*)` })
      .from(notifications)
      .where(and(...scopedConditions, isNotNull(notifications.readAt))),
    db
      .select({ count: sql<number>`count(*)` })
      .from(notifications)
      .where(and(...scopedConditions, isNull(notifications.readAt))),
  ]);

  const unreadCount = Number(unreadRow?.count ?? 0);
  const totalCount = Number(totalRow?.count ?? 0);
  const readInScope = Number(readRow?.count ?? 0);
  const unreadInScope = Number(scopedUnreadRow?.count ?? 0);
  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE));
  const currentPage = Math.min(requestedPage, totalPages);

  const all = await db
    .select()
    .from(notifications)
    .where(and(...filteredConditions))
    .orderBy(desc(notifications.createdAt), desc(notifications.id))
    .limit(PAGE_SIZE)
    .offset((currentPage - 1) * PAGE_SIZE);

  const pageHref = (page: number) => {
    const params = new URLSearchParams();
    if (typeFilter) params.set("type", typeFilter);
    if (readFilter) params.set("read", readFilter);
    if (page > 1) params.set("page", String(page));
    const query = params.toString();
    return `/notifications${query ? `?${query}` : ""}`;
  };

  const selectedTypeLabel = typeFilter
    ? ts(lang, TYPE_TABS.find((tab) => tab.value === typeFilter)?.label ?? typeFilter)
    : ts(lang, "الكل");
  const deleteConfirmation = lang === "en"
    ? `Permanently delete ${readInScope} read notification(s) in the “${selectedTypeLabel}” filter across all pages? This cannot be undone.`
    : `سيتم حذف ${readInScope} إشعاراً مقروءاً ضمن تصفية «${selectedTypeLabel}» في جميع الصفحات نهائياً. لا يمكن التراجع عن هذا الإجراء.`;

  return (
    <div className="animate-fadein page-stack">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 items-start gap-3.5">
          <span className="icon-tile h-12 w-12"><Bell className="h-5 w-5" /></span>
          <div className="min-w-0">
            <h1 className="text-[1.65rem] font-extrabold leading-snug tracking-tight text-foreground">{ts(lang, "الإشعارات")}</h1>
            <p className="mt-1.5 text-sm leading-6 text-muted-foreground">
              {unreadCount > 0
                ? ts(lang, "لديك {n} إشعارات غير مقروءة", { n: unreadCount })
                : ts(lang, "جميع الإشعارات مقروءة")}
            </p>
          </div>
        </div>
        {readFilter !== "read" && unreadInScope > 0 && (
          <NotificationActionForm
            action={markAllNotificationsRead}
            typeFilter={typeFilter}
            label={ts(lang, "تحديد الكل كمقروء")}
            pendingLabel={lang === "en" ? "Updating…" : "جارٍ التحديث…"}
            icon={<CheckCheck className="h-4 w-4" />}
            className="inline-flex h-10 items-center gap-2 rounded-xl border border-border bg-card px-4 text-sm font-semibold text-foreground shadow-sm transition-all duration-150 hover:bg-muted hover:shadow active:scale-[0.98] disabled:cursor-wait disabled:opacity-60"
          />
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {TYPE_TABS.map((tab) => {
          const active = typeFilter === tab.value;
          const params = new URLSearchParams();
          if (tab.value) params.set("type", tab.value);
          if (readFilter) params.set("read", readFilter);
          const query = params.toString();
          return (
            <Link
              key={tab.value}
              href={`/notifications${query ? `?${query}` : ""}`}
              aria-current={active ? "page" : undefined}
              className={cn(
                "h-9 rounded-xl px-4 py-1.5 text-xs font-bold transition-all duration-150 active:scale-[0.97]",
                active
                  ? "bg-primary text-primary-foreground shadow-md shadow-primary/25"
                  : "border border-border bg-card text-muted-foreground shadow-sm hover:bg-muted hover:text-foreground hover:shadow",
              )}
            >
              {ts(lang, tab.label)}
            </Link>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {READ_TABS.map((tab) => {
          const active = readFilter === tab.value;
          const params = new URLSearchParams();
          if (tab.value) params.set("read", tab.value);
          if (typeFilter) params.set("type", typeFilter);
          const query = params.toString();
          return (
            <Link
              key={tab.value}
              href={`/notifications${query ? `?${query}` : ""}`}
              aria-current={active ? "page" : undefined}
              className={cn(
                "h-8 rounded-lg px-3.5 py-1 text-[11px] font-bold transition-all duration-150",
                active
                  ? "bg-muted-foreground/10 text-foreground shadow-sm ring-1 ring-inset ring-border"
                  : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
              )}
            >
              {tab.value === "unread" && unreadCount > 0
                ? ts(lang, "{label} ({n})", { label: ts(lang, tab.label), n: unreadCount })
                : ts(lang, tab.label)}
            </Link>
          );
        })}
        {readFilter !== "unread" && readInScope > 0 && (
          <div className="ms-auto">
            <NotificationActionForm
              action={deleteReadNotifications}
              typeFilter={typeFilter}
              label={ts(lang, "حذف المقروءة")}
              pendingLabel={ts(lang, "جاري الحذف...")}
              confirmation={deleteConfirmation}
              icon={<Trash2 className="h-3.5 w-3.5" />}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-card px-3.5 text-xs font-semibold text-red-600 shadow-sm transition-all duration-150 hover:bg-red-50 hover:shadow active:scale-[0.98] disabled:cursor-wait disabled:opacity-60 dark:text-red-400 dark:hover:bg-red-950/20"
            />
          </div>
        )}
      </div>

      <NotificationList items={all} typeFilter={typeFilter} />

      {totalPages > 1 && (
        <nav
          aria-label={lang === "en" ? "Notification pages" : "صفحات الإشعارات"}
          className="flex flex-wrap items-center justify-center gap-3 pt-2"
        >
          {currentPage > 1 && (
            <Link href={pageHref(currentPage - 1)} className="rounded-xl border border-border bg-card px-4 py-2 text-sm font-semibold hover:bg-muted">
              {ts(lang, "الصفحة السابقة")}
            </Link>
          )}
          <span className="tnum text-sm text-muted-foreground">
            {ts(lang, "الصفحة {p} من {t}", { p: currentPage, t: totalPages })}
            {" · "}
            {lang === "en" ? `${totalCount} total` : `${totalCount} إجمالاً`}
          </span>
          {currentPage < totalPages && (
            <Link href={pageHref(currentPage + 1)} className="rounded-xl border border-border bg-card px-4 py-2 text-sm font-semibold hover:bg-muted">
              {ts(lang, "الصفحة التالية")}
            </Link>
          )}
        </nav>
      )}
    </div>
  );
}
