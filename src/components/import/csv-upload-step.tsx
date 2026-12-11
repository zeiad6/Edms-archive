"use client";

import { useCallback, useRef, useState } from "react";
import { FileSpreadsheet, Loader2, Upload } from "lucide-react";
import { toast } from "sonner";
import { t } from "@/lib/i18n";
import { useLang } from "@/components/lang-provider";
import {
  CsvParseError,
  MAX_CSV_FILE_BYTES,
  MAX_CSV_ROWS,
  parseCsv,
  type CsvRow,
} from "@/lib/csv-import";

export function UploadStep({
  onParsed,
}: {
  onParsed: (headers: string[], rows: CsvRow[]) => void;
}) {
  const { lang } = useLang();
  const inputRef = useRef<HTMLInputElement>(null);
  const readingRef = useRef(false);
  const [dragging, setDragging] = useState(false);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fail = useCallback((message: string) => {
    const localized = t(message);
    setError(localized);
    toast.error(localized);
  }, []);

  const handleFile = useCallback(
    (file: File) => {
      if (readingRef.current) return;
      setError(null);
      if (!file.name.toLowerCase().endsWith(".csv")) {
        fail("الرجاء اختيار ملف CSV");
        return;
      }
      if (file.size === 0) {
        fail("الملف لا يحتوي على بيانات صالحة");
        return;
      }
      if (file.size > MAX_CSV_FILE_BYTES) {
        fail("حجم ملف CSV يتجاوز الحد المسموح (5 ميغابايت)");
        return;
      }

      const reader = new FileReader();
      readingRef.current = true;
      setReading(true);
      const finish = () => {
        readingRef.current = false;
        setReading(false);
      };

      reader.onload = () => {
        try {
          if (typeof reader.result !== "string") {
            throw new CsvParseError("تعذّر قراءة الملف كنص UTF-8");
          }
          const { headers, rows } = parseCsv(reader.result);
          if (headers.length === 0) {
            fail("الملف لا يحتوي على بيانات صالحة");
            return;
          }
          if (rows.length === 0) {
            fail("الملف لا يحتوي على سجلات");
            return;
          }
          onParsed(headers, rows);
        } catch (cause) {
          fail(cause instanceof Error ? cause.message : "تعذّر تحليل ملف CSV");
        } finally {
          finish();
        }
      };
      reader.onerror = () => {
        fail("تعذّر قراءة الملف. تحقق من الصلاحيات وحاول مرة أخرى.");
        finish();
      };
      reader.onabort = () => {
        fail("تم إلغاء قراءة الملف. حاول مرة أخرى.");
        finish();
      };

      try {
        reader.readAsText(file, "UTF-8");
      } catch {
        fail("تعذّر بدء قراءة الملف. حاول مرة أخرى.");
        finish();
      }
    },
    [fail, onParsed],
  );

  return (
    <div className="mx-auto max-w-xl animate-rise space-y-6">
      <div className="text-center">
        <span className="icon-tile mx-auto h-16 w-16 !rounded-2xl"><FileSpreadsheet className="h-8 w-8" /></span>
        <h2 className="mt-4 text-xl font-extrabold text-foreground">{t("استيراد مستندات من CSV")}</h2>
        <p className="section-sub mx-auto mt-2 max-w-md">{t("ارفع ملف CSV لإنشاء مستندات بالجملة. العمود الأول يُستخدم كعنوان تلقائياً.")}</p>
      </div>

      <button
        type="button"
        disabled={reading}
        aria-busy={reading}
        aria-describedby="csv-upload-constraints"
        onDragOver={(event) => {
          event.preventDefault();
          if (!reading) setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          event.preventDefault();
          setDragging(false);
          const file = event.dataTransfer.files[0];
          if (file) handleFile(file);
        }}
        onClick={() => inputRef.current?.click()}
        className={`card-interactive flex w-full cursor-pointer flex-col items-center gap-3 rounded-2xl border-2 border-dashed p-12 shadow-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-wait disabled:opacity-70 ${
          dragging
            ? "border-primary bg-primary/5 shadow-card"
            : "border-border bg-card hover:border-primary/40 hover:bg-primary/[0.03]"
        }`}
      >
        {reading ? (
          <Loader2 className="h-10 w-10 animate-spin text-primary" />
        ) : (
          <Upload className={`h-10 w-10 ${dragging ? "text-primary" : "text-muted-foreground"}`} />
        )}
        <span className="text-sm font-semibold text-foreground">
          {reading
            ? t("جارٍ تحليل الملف…")
            : dragging
              ? t("أفلت الملف هنا")
              : t("اسحب وأفلت ملف CSV هنا، أو اضغط للاختيار")}
        </span>
        <span
          id="csv-upload-constraints"
          className="rounded-lg bg-muted/70 px-2 py-0.5 text-xs text-muted-foreground ring-1 ring-inset ring-border/50"
        >
          {lang === "en"
            ? `UTF-8 only · 5 MiB · ${MAX_CSV_ROWS.toLocaleString("en-US")} rows`
            : `UTF-8 فقط · 5 ميغابايت · ${MAX_CSV_ROWS.toLocaleString("ar-SA")} سجل`}
        </span>
      </button>

      <input
        ref={inputRef}
        type="file"
        accept=".csv,text/csv"
        tabIndex={-1}
        className="hidden"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) handleFile(file);
        }}
      />

      {error && (
        <p role="alert" className="rounded-xl border border-danger/30 bg-danger/10 px-3 py-2 text-sm text-danger">
          {error}
        </p>
      )}

      <details className="section-card card-sheen !rounded-2xl">
        <summary className="cursor-pointer text-sm font-semibold text-foreground">{t("مثال: تنسيق CSV")}</summary>
        <pre className="tnum mt-3 overflow-x-auto rounded-xl border border-border bg-muted p-3 text-xs leading-6 text-muted-foreground" dir="ltr">
{`title,description,department,docType,tags,docDate
عقد صيانة,عقد صيانة سنوي,تقنية,عقد,صيانة,2026-01-15
فاتورة كهرباء,فاتورة شهر يوليو,مالية,فاتورة,كهرباء,2026-07-01`}
        </pre>
      </details>
    </div>
  );
}
