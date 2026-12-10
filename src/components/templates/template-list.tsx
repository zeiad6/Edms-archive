import { AlertCircle, FileText, Loader2, Pencil, Trash2 } from "lucide-react";
import { Card } from "@/components/ui";
import type { Template } from "./template-types";
import { t as tr } from "@/lib/i18n";
import { useLang } from "@/components/lang-provider";

interface TemplateListProps {
  busy: boolean;
  error: string | null;
  templates: Template[];
  search: string;
  deletingId: number | null;
  onEdit: (template: Template) => void;
  onDelete: (id: number) => void;
  onRetry: () => void;
}

const STATUS_CLASSES = {
  active: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
  draft: "bg-amber-500/10 text-amber-700 dark:text-amber-400",
  archived: "bg-muted text-muted-foreground",
} as const;

export function TemplateList({
  busy,
  error,
  templates,
  search,
  deletingId,
  onEdit,
  onDelete,
  onRetry,
}: TemplateListProps) {
  useLang(); // re-render on language toggle
  return (
    <Card className="section-card card-sheen animate-rise">
      {busy ? (
        <div role="status" aria-label={tr("جارٍ التحميل...")} className="flex justify-center py-12">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      ) : error ? (
        <div role="alert" className="flex flex-col items-center gap-3 py-12 text-center">
          <AlertCircle className="h-7 w-7 text-danger" />
          <p className="text-sm text-danger">{error}</p>
          <button
            type="button"
            onClick={onRetry}
            className="rounded-xl border border-border bg-card px-4 py-2 text-sm font-semibold text-foreground hover:bg-muted"
          >
            {tr("إعادة المحاولة")}
          </button>
        </div>
      ) : templates.length === 0 ? (
        <div className="animate-fadein py-12 text-center text-sm text-muted-foreground">
          <span className="icon-tile mx-auto mb-3 h-14 w-14"><FileText className="h-6 w-6" /></span>
          <p>{search ? tr("لا توجد نتائج للبحث") : tr("لا توجد قوالب بعد. أنشئ قالباً لتبدأ.")}</p>
        </div>
      ) : (
        <div className="stagger grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {templates.map((template) => (
            <div
              key={template.id}
              className="card-interactive group flex flex-col justify-between rounded-2xl border border-border bg-card p-4 shadow-soft"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="icon-tile h-8 w-8 shrink-0 !rounded-xl"><FileText className="h-4 w-4" /></span>
                  <span className="truncate text-sm font-semibold text-foreground">{template.name}</span>
                  <span className={`shrink-0 rounded-lg px-2 py-0.5 text-[11px] font-semibold ${STATUS_CLASSES[template.status]}`}>
                    {tr(template.status === "active" ? "نشط" : template.status === "draft" ? "مسودة" : "مؤرشف")}
                  </span>
                  {template.docType && (
                    <span className="shrink-0 rounded-lg bg-primary/10 px-2 py-0.5 text-[11px] font-semibold text-primary ring-1 ring-inset ring-primary/20">
                      {template.docType}
                    </span>
                  )}
                </div>
                {template.description && (
                  <p className="mt-1 text-xs text-muted-foreground line-clamp-2">{template.description}</p>
                )}
                <div className="mt-2 flex flex-wrap gap-2 text-[11px] text-muted-foreground">
                  {template.titlePattern && (
                    <span className="rounded-lg bg-muted/70 px-1.5 py-0.5 font-mono ring-1 ring-inset ring-border/50">{tr("العنوان: {x}", { x: template.titlePattern })}</span>
                  )}
                  {template.defaultTags && (
                    <span className="rounded-lg bg-muted/70 px-1.5 py-0.5 ring-1 ring-inset ring-border/50">{tr("الوسوم: {x}", { x: template.defaultTags })}</span>
                  )}
                </div>
              </div>
              <div className="toolbar mt-3 gap-1 border-t border-border/60 pt-2.5">
                <button
                  type="button"
                  disabled={deletingId !== null}
                  onClick={() => onEdit(template)}
                  className="inline-flex flex-1 items-center justify-center gap-1 rounded-xl px-2 py-1.5 text-xs font-semibold text-muted-foreground transition hover:bg-primary/10 hover:text-primary active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Pencil className="h-3.5 w-3.5" />{tr("تعديل")}</button>
                <button
                  type="button"
                  disabled={deletingId !== null}
                  onClick={() => onDelete(template.id)}
                  className="inline-flex flex-1 items-center justify-center gap-1 rounded-xl px-2 py-1.5 text-xs font-semibold text-muted-foreground transition hover:bg-danger/10 hover:text-danger active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {deletingId === template.id
                    ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    : <Trash2 className="h-3.5 w-3.5" />}
                  {deletingId === template.id ? tr("جاري الحذف...") : tr("حذف")}</button>
              </div>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}
