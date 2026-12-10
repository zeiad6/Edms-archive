import { Filter } from "lucide-react";
import { cn, STATUS_META } from "@/lib/format";
import type { DeptOption, TagOption } from "./search-types";
import { t as tr } from "@/lib/i18n";
import { useLang } from "@/components/lang-provider";

export interface SearchFiltersProps {
  docTypes: string[];
  departments: DeptOption[];
  tags: TagOption[];
  statuses: string[];
  selectedTypes: string[];
  selectedDepts: number[];
  selectedTags: number[];
  selectedStatuses: string[];
  dateFrom: string;
  dateTo: string;
  onToggleType: (t: string) => void;
  onToggleDept: (id: number) => void;
  onToggleTag: (id: number) => void;
  onToggleStatus: (s: string) => void;
  onDateFromChange: (v: string) => void;
  onDateToChange: (v: string) => void;
  onClearAll: () => void;
  optionsLoading: boolean;
  optionsError: boolean;
  onRetryOptions: () => void;
}

export function SearchFilters({
  docTypes,
  departments,
  tags,
  statuses,
  selectedTypes,
  selectedDepts,
  selectedTags,
  selectedStatuses,
  dateFrom,
  dateTo,
  onToggleType,
  onToggleDept,
  onToggleTag,
  onToggleStatus,
  onDateFromChange,
  onDateToChange,
  onClearAll,
  optionsLoading,
  optionsError,
  onRetryOptions,
}: SearchFiltersProps) {
  useLang(); // re-render on language toggle
  return (
    <div className="card-sheen rounded-2xl border border-border/70 bg-card p-5 shadow-card ring-1 ring-inset ring-primary/5 sm:p-6">
      <div className="mb-3 flex items-center justify-between">
        <span className="flex items-center gap-2 text-xs font-bold text-foreground">
          <Filter className="h-3.5 w-3.5 text-primary" />{tr("خيارات البحث المتقدم")}</span>
        <button type="button" onClick={onClearAll} className="text-xs text-rose-500 hover:text-rose-400">{tr("إزالة الكل")}</button>
      </div>

      {optionsError && (
        <div role="alert" className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-danger/20 bg-danger/10 px-3 py-2 text-xs text-danger">
          <span>{tr("حدث خطأ في الاتصال بالخادم")}</span>
          <button type="button" onClick={onRetryOptions} className="font-bold underline underline-offset-4">
            {tr("إعادة المحاولة")}
          </button>
        </div>
      )}
      {optionsLoading && <p role="status" className="sr-only">{tr("جارٍ التحميل...")}</p>}

      <div className="grid gap-5 md:grid-cols-2 lg:grid-cols-4">
        {/* Doc types */}
        <div>
          <label className="mb-1.5 flex items-center justify-between gap-2 text-[11px] font-semibold text-muted-foreground">
            <span>{tr("نوع المستند")}</span>
            {selectedTypes.length > 0 && (
              <span className="rounded-full bg-primary/10 px-1.5 py-px text-[9px] font-bold text-primary ring-1 ring-inset ring-primary/20">
                {selectedTypes.length}
              </span>
            )}
          </label>
          <div className="flex max-h-40 flex-wrap gap-2 overflow-y-auto rounded-xl bg-muted/60 p-2.5 ring-1 ring-inset ring-border/40">
            {docTypes.map((t) => {
              const active = selectedTypes.includes(t);
              return (
                <button
                  key={t}
                  type="button"
                  onClick={() => onToggleType(t)}
                  aria-pressed={active}
                  className={cn(
                    "rounded-lg px-2.5 py-1 text-xs font-medium ring-1 ring-inset transition-all duration-150",
                    active
                      ? "bg-primary text-primary-foreground shadow-sm shadow-primary/20 ring-primary/30"
                      : "text-muted-foreground ring-transparent hover:bg-background hover:ring-border/60"
                  )}
                >
                  {tr(t)}
                </button>
              );
            })}
          </div>
        </div>

        {/* Departments */}
        <div>
          <label className="mb-1.5 flex items-center justify-between gap-2 text-[11px] font-semibold text-muted-foreground">
            <span>{tr("القسم")}</span>
            {selectedDepts.length > 0 && (
              <span className="rounded-full bg-primary/10 px-1.5 py-px text-[9px] font-bold text-primary ring-1 ring-inset ring-primary/20">
                {selectedDepts.length}
              </span>
            )}
          </label>
          <div className="max-h-40 space-y-1 overflow-y-auto rounded-xl bg-muted/60 p-2 ring-1 ring-inset ring-border/40">
            {departments.map((d) => {
              const active = selectedDepts.includes(d.id);
              return (
                <button
                  key={d.id}
                  type="button"
                  onClick={() => onToggleDept(d.id)}
                  aria-pressed={active}
                  className={cn(
                    "flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs font-medium text-start transition-colors duration-150",
                    active
                      ? "bg-primary/10 text-primary ring-1 ring-inset ring-primary/15"
                      : "text-muted-foreground hover:bg-background/60"
                  )}
                >
                  <span className={cn("h-1.5 w-1.5 rounded-full", active ? "bg-primary" : "bg-muted-foreground/30")} />
                  {d.name}
                </button>
              );
            })}
            {departments.length === 0 && !optionsError && (
              <span className="text-[10px] text-muted-foreground">
                {optionsLoading ? tr("جارٍ التحميل...") : tr("لا توجد نتائج")}
              </span>
            )}
          </div>
        </div>

        {/* Tags */}
        <div>
          <label className="mb-1.5 flex items-center justify-between gap-2 text-[11px] font-semibold text-muted-foreground">
            <span>{tr("الوسم")}</span>
            {selectedTags.length > 0 && (
              <span className="rounded-full bg-primary/10 px-1.5 py-px text-[9px] font-bold text-primary ring-1 ring-inset ring-primary/20">
                {selectedTags.length}
              </span>
            )}
          </label>
          <div className="max-h-40 space-y-1 overflow-y-auto rounded-lg bg-muted/60 p-2">
            {tags.map((t) => {
              const active = selectedTags.includes(t.id);
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => onToggleTag(t.id)}
                  aria-pressed={active}
                  className={cn(
                    "flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs font-medium text-start transition-colors duration-150",
                    active
                      ? "bg-primary/10 text-primary ring-1 ring-inset ring-primary/15"
                      : "text-muted-foreground hover:bg-background/60"
                  )}
                >
                  <span
                    className="h-1.5 w-1.5 rounded-full"
                    style={{ backgroundColor: active ? undefined : t.color }}
                  />
                  {t.name}
                </button>
              );
            })}
            {tags.length === 0 && !optionsError && (
              <span className="text-[10px] text-muted-foreground">
                {optionsLoading ? tr("جارٍ التحميل...") : tr("لا توجد نتائج")}
              </span>
            )}
          </div>
        </div>

        {/* Status + dates */}
        <div className="space-y-3">
          <div>
            <label className="mb-1.5 flex items-center justify-between gap-2 text-[11px] font-semibold text-muted-foreground">
              <span>{tr("الحالة")}</span>
              {selectedStatuses.length > 0 && (
                <span className="rounded-full bg-primary/10 px-1.5 py-px text-[9px] font-bold text-primary ring-1 ring-inset ring-primary/20">
                  {selectedStatuses.length}
                </span>
              )}
            </label>
            <div className="flex flex-wrap gap-2 rounded-xl bg-muted/60 p-2.5 ring-1 ring-inset ring-border/40">
              {statuses.map((s) => {
                const active = selectedStatuses.includes(s);
                return (
                  <button
                    key={s}
                    type="button"
                    onClick={() => onToggleStatus(s)}
                    aria-pressed={active}
                    className={cn(
                      "rounded-lg px-2.5 py-1 text-xs font-medium ring-1 ring-inset transition-all duration-150",
                      active
                        ? "bg-primary text-primary-foreground shadow-sm shadow-primary/20 ring-primary/30"
                        : "text-muted-foreground ring-transparent hover:bg-background hover:ring-border/60"
                    )}
                  >
                    {tr(STATUS_META[s]?.label || s)}
                  </button>
                );
              })}
            </div>
          </div>
          <div>
            <div id="advanced-search-date-label" className="mb-1.5 text-[11px] font-semibold text-muted-foreground">{tr("نطاق التاريخ")}</div>
            <div className="flex gap-2" role="group" aria-labelledby="advanced-search-date-label">
              <label htmlFor="advanced-search-date-from" className="sr-only">{tr("من")}</label>
              <input
                id="advanced-search-date-from"
                type="date"
                value={dateFrom}
                onChange={(e) => onDateFromChange(e.target.value)}
                className="w-full rounded-xl border border-border bg-card px-2.5 py-2 text-xs text-foreground shadow-sm outline-none transition-all duration-150 hover:border-primary/25 focus:border-primary/40 focus:ring-2 focus:ring-primary/20"
              />
              <span className="self-center text-[10px] text-muted-foreground" aria-hidden>{tr("إلى")}</span>
              <label htmlFor="advanced-search-date-to" className="sr-only">{tr("إلى")}</label>
              <input
                id="advanced-search-date-to"
                type="date"
                value={dateTo}
                onChange={(e) => onDateToChange(e.target.value)}
                className="w-full rounded-xl border border-border bg-card px-2.5 py-2 text-xs text-foreground shadow-sm outline-none transition-all duration-150 hover:border-primary/25 focus:border-primary/40 focus:ring-2 focus:ring-primary/20"
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
