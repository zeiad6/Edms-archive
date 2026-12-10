import { Layers } from "lucide-react";
import { FileItemRow } from "./file-item-row";
import type { FileItem } from "./types";
import { t } from "@/lib/i18n";
import { useLang } from "@/components/lang-provider";

export function FileList({
  files,
  busy,
  doneCount,
  onAdd,
  onClear,
  onRemove,
}: {
  files: FileItem[];
  busy: boolean;
  doneCount: number;
  onAdd: () => void;
  onClear: () => void;
  onRemove: (id: string) => void;
}) {
  useLang(); // re-render on language toggle
  return (
    <div className="overflow-hidden rounded-2xl border border-border bg-card shadow-card">
      <div className="flex items-center justify-between gap-2 border-b border-border bg-muted/40 px-4 py-3">
        <span className="tnum flex items-center gap-2 text-xs font-medium text-muted-foreground">
          <Layers className="h-4 w-4 text-primary" />
          {t("{n} ملف", { n: files.length })}{doneCount > 0 && t(" (تم رفع {n})", { n: doneCount })}
        </span>
        {busy ? (
          <button
            type="button"
            onClick={onClear}
            className="min-h-8 rounded-lg px-2 text-xs font-semibold text-rose-600 hover:bg-rose-500/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:text-rose-400"
          >{t("إلغاء الرفع")}</button>
        ) : (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onAdd}
              className="min-h-8 rounded-lg px-1 text-xs font-medium text-primary hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >{t("+ إضافة ملفات")}</button>
            <span className="text-muted-foreground">·</span>
            <button
              type="button"
              onClick={onClear}
              className="min-h-8 rounded-lg px-1 text-xs font-medium text-rose-500 hover:text-rose-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >{doneCount === files.length ? t("بدء رفع جديد") : t("إزالة الكل")}</button>
          </div>
        )}
      </div>
      <div className="max-h-72 divide-y divide-border overflow-y-auto">
        {files.map((item) => (
          <FileItemRow key={item.id} item={item} busy={busy} onRemove={onRemove} />
        ))}
      </div>
    </div>
  );
}
