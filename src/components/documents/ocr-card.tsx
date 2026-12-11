import { AlertTriangle, ScanText } from "lucide-react";
import { Card } from "@/components/ui";
import { cn } from "@/lib/format";
import { runDocumentOcr } from "@/actions/documents";
import { ts } from "@/lib/i18n";
import { getServerLang } from "@/lib/server-lang";

interface Doc {
  id: number;
  ocrProcessed: number;
  contentText: string | null;
}

export async function OcrCard({ doc }: { doc: Doc }) {
  const lang = await getServerLang();
  const status = doc.ocrProcessed === 1
    ? {
        label: ts(lang, "مُعالَج — وُجد نص"),
        className: "bg-emerald-500/10 text-emerald-700 ring-emerald-500/20 dark:text-emerald-400",
        retry: false,
      }
    : doc.ocrProcessed === 2
      ? {
          label: ts(lang, "مُعالَج — لا يوجد نص"),
          className: "bg-slate-500/10 text-slate-700 ring-slate-500/20 dark:text-slate-300",
          retry: false,
        }
      : doc.ocrProcessed === 0
        ? {
            label: ts(lang, "بانتظار المعالجة"),
            className: "bg-amber-500/10 text-amber-700 ring-amber-500/20 dark:text-amber-400",
            retry: true,
          }
        : {
            label: doc.ocrProcessed === -1 ? ts(lang, "فشل استخراج النص") : ts(lang, "حالة معالجة غير معروفة"),
            className: "bg-rose-500/10 text-rose-700 ring-rose-500/20 dark:text-rose-400",
            retry: true,
          };
  const emptyText = doc.ocrProcessed === -1
    ? ts(lang, "تعذر استخراج النص من هذا المستند. لم تفشل عملية الرفع؛ يمكنك إعادة محاولة OCR.")
    : doc.ocrProcessed === 2
      ? ts(lang, "اكتملت المعالجة ولم يُعثر على نص قابل للاستخراج في المستند.")
      : ts(lang, "لا يوجد نص مستخرج بعد. سيُفهرس المحتوى تلقائياً في محرك البحث بعد المعالجة.");

  return (
    <Card className="card-sheen p-4 sm:p-5">
      <div className="mb-2.5 flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-bold text-foreground">
          <span className="icon-tile h-7 w-7 bg-primary/10 text-primary [&_svg]:h-3.5 [&_svg]:w-3.5"><ScanText className="h-3.5 w-3.5" /></span>
          {ts(lang, "النص المستخرج (OCR)")}
        </h3>
        <span className={cn("rounded-full px-2.5 py-1 text-[11px] font-semibold shadow-soft ring-1 ring-inset", status.className)}>
          {status.label}
        </span>
      </div>
      <p className="rounded-xl bg-muted p-4 text-sm leading-6 text-muted-foreground shadow-inner">
        {doc.contentText || emptyText}
      </p>
      {doc.ocrProcessed === -1 && !doc.contentText && (
        <p role="alert" className="mt-2 flex items-start gap-2 text-xs text-rose-700 dark:text-rose-300">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />{emptyText}
        </p>
      )}
      {status.retry && (
        <form action={runDocumentOcr} className="mt-3">
          <input type="hidden" name="id" value={doc.id} />
          <button
            type="submit"
            className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground shadow-md shadow-primary/25 transition hover:-translate-y-px hover:opacity-90 hover:shadow-lg active:translate-y-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
          >
            <ScanText className="h-4 w-4" />
            {doc.ocrProcessed === -1 ? ts(lang, "إعادة محاولة استخراج النص (OCR)") : ts(lang, "تشغيل استخراج النص (OCR)")}
          </button>
        </form>
      )}
    </Card>
  );
}
