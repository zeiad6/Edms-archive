"use client";
import { t } from "@/lib/i18n";
import { useLang } from "@/components/lang-provider";

import { useRef, useState } from "react";
import { CheckCircle2 } from "lucide-react";
import { toast } from "sonner";
import { UploadStep } from "@/components/import/csv-upload-step";
import { PreviewStep } from "@/components/import/csv-preview-step";
import { DoneStep } from "@/components/import/csv-done-step";
import type { Step, CsvRow, ApiResponse } from "@/lib/csv-import";

function isApiResponse(value: unknown): value is ApiResponse {
  if (!value || typeof value !== "object") return false;
  const data = value as Record<string, unknown>;
  return (
    typeof data.total === "number" &&
    typeof data.imported === "number" &&
    typeof data.failed === "number" &&
    Array.isArray(data.results) && data.results.every((item) =>
      item && typeof item === "object" &&
      typeof (item as Record<string, unknown>).row === "number" &&
      typeof (item as Record<string, unknown>).success === "boolean"
    )
  );
}

export default function CsvImportPage() {
  const { lang } = useLang();
  const importingRef = useRef(false);
  const [step, setStep] = useState<Step>("upload");
  const [headers, setHeaders] = useState<string[]>([]);
  const [rows, setRows] = useState<CsvRow[]>([]);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [result, setResult] = useState<ApiResponse | null>(null);

  const handleParsed = (h: string[], r: CsvRow[]) => {
    setHeaders(h);
    setRows(r);
    setImportError(null);
    setResult(null);
    setStep("preview");
  };

  const handleImport = async (mapping: Record<string, string>) => {
    if (importingRef.current) return;
    const question = lang === "en"
      ? `Create ${rows.length} documents from this CSV? This bulk import cannot be undone from this screen.`
      : `سيتم إنشاء ${rows.length} مستنداً من ملف CSV. لا يمكن التراجع عن الاستيراد الجماعي من هذه الشاشة. هل تريد المتابعة؟`;
    if (!window.confirm(question)) return;

    importingRef.current = true;
    setImporting(true);
    setImportError(null);
    try {
      const response = await fetch("/api/documents/import-csv", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rows, mapping }),
      });
      const data: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        const message = data && typeof data === "object" && "error" in data && typeof data.error === "string"
          ? data.error
          : "فشل الاتصال";
        throw new Error(message);
      }
      if (!isApiResponse(data)) throw new Error("استجابة الخادم غير صالحة");
      setResult(data);
      setStep("done");
      toast.success(t("تم استيراد {n} مستند", { n: data.imported }));
    } catch (error) {
      const rawMessage = error instanceof Error ? error.message : "";
      const translated = rawMessage ? t(rawMessage) : "";
      const isArabic = /[\u0600-\u06ff]/.test(rawMessage);
      const message = lang === "en"
        ? isArabic && translated === rawMessage
          ? "The import could not be completed. Please try again."
          : translated || "The import could not be completed. Please try again."
        : isArabic
          ? translated
          : "حدث خطأ في الاتصال بالخادم";
      setImportError(message);
      toast.error(message);
    } finally {
      importingRef.current = false;
      setImporting(false);
    }
  };

  const handleReset = () => {
    setStep("upload");
    setHeaders([]);
    setRows([]);
    setResult(null);
    setImportError(null);
    importingRef.current = false;
    setImporting(false);
  };

  return (
    <div className="mx-auto max-w-4xl px-4 py-8">
      {/* Steps indicator */}
      <div className="mb-8 flex items-center justify-center gap-2">
        {(["upload", "preview", "done"] as const).map((s, i) => (
          <div key={s} className="flex items-center gap-2">
            <div
              className={`flex h-8 w-8 items-center justify-center rounded-full text-xs font-bold ${
                step === s
                  ? "bg-indigo-600 text-white"
                  : step === "done" && s === "done"
                  ? "bg-green-500 text-white"
                  : "bg-gray-200 text-gray-500 dark:bg-gray-700 dark:text-gray-400"
              }`}
            >
              {step === "done" && s === "done" ? (
                <CheckCircle2 className="h-4 w-4" />
              ) : s === "done" ? (
                <CheckCircle2 className="h-4 w-4" />
              ) : (
                i + 1
              )}
            </div>
            <span
              className={`text-xs ${
                step === s
                  ? "font-semibold text-indigo-600 dark:text-indigo-400"
                  : "text-gray-400"
              }`}
            >
              {s === "upload" ? t("رفع الملف") : s === "preview" ? t("معاينة") : t("اكتمال")}
            </span>
            {i < 2 && (
              <div
                className={`h-px w-8 ${
                  (step === "preview" || step === "done") && i === 0
                    ? "bg-indigo-500"
                    : step === "done" && i === 1
                    ? "bg-indigo-500"
                    : "bg-gray-300 dark:bg-gray-600"
                }`}
              />
            )}
          </div>
        ))}
      </div>

      {/* Step content */}
      {step === "upload" && <UploadStep onParsed={handleParsed} />}
      {step === "preview" && (
        <PreviewStep
          headers={headers}
          rows={rows}
          onBack={() => {
            setImportError(null);
            setStep("upload");
          }}
          onImport={handleImport}
          importing={importing}
          error={importError}
        />
      )}
      {step === "done" && result && (
        <DoneStep result={result} onReset={handleReset} />
      )}
    </div>
  );
}
