"use client";
import { t } from "@/lib/i18n";
import { useLang } from "@/components/lang-provider";

import { useEffect, useState } from "react";
import { AlertCircle, Loader2, RefreshCw } from "lucide-react";
import { SignaturePad, SignatureDisplay } from "./signature-pad";

interface SigItem {
  id: number;
  label: string | null;
  dataUrl: string;
  createdAt: string;
}

function isSignatureItem(value: unknown): value is SigItem {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<SigItem>;
  return Number.isInteger(item.id) && typeof item.dataUrl === "string" && typeof item.createdAt === "string";
}

export function SignaturesSection({ documentId }: { documentId: number }) {
  useLang();
  const [sigs, setSigs] = useState<SigItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    setSigs([]);
    void fetch(`/api/signatures?documentId=${encodeURIComponent(documentId)}`, { signal: controller.signal })
      .then(async (response) => {
        const data: unknown = await response.json().catch(() => null);
        if (!response.ok) {
          const message = (data as { error?: unknown } | null)?.error;
          throw new Error(typeof message === "string" ? message : "تعذر تحميل التوقيعات");
        }
        if (!Array.isArray(data) || !data.every(isSignatureItem)) throw new Error("بيانات التوقيعات غير صالحة");
        return data;
      })
      .then((data) => {
        if (!controller.signal.aborted) setSigs(data);
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setError(cause instanceof Error ? t(cause.message) : t("تعذر تحميل التوقيعات"));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [documentId, refreshKey]);

  return (
    <div className="space-y-4 px-1 pb-1 pt-4">
      <SignaturePad documentId={documentId} onSigned={() => setRefreshKey((key) => key + 1)} />

      <div className="space-y-2.5">
        <h4 className="flex items-center gap-2 text-xs font-bold text-muted-foreground">{t("التوقيعات السابقة")}</h4>
        {loading ? (
          <p role="status" className="inline-flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" />{t("جارٍ تحميل التوقيعات...")}</p>
        ) : error ? (
          <div role="alert" className="rounded-xl bg-rose-500/10 px-3 py-2.5 text-xs text-rose-700 ring-1 ring-inset ring-rose-500/20 dark:text-rose-300">
            <p className="flex items-start gap-2"><AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />{error}</p>
            <button type="button" onClick={() => setRefreshKey((key) => key + 1)} className="mt-2 inline-flex min-h-9 items-center gap-1 rounded-lg border border-rose-500/25 px-2.5 font-semibold hover:bg-rose-500/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <RefreshCw className="h-3 w-3" />{t("إعادة تحميل التوقيعات")}
            </button>
          </div>
        ) : sigs.length === 0 ? (
          <p className="rounded-xl bg-muted/50 px-3 py-2.5 text-center text-xs text-muted-foreground ring-1 ring-inset ring-border/40">{t("لا توجد توقيعات بعد.")}</p>
        ) : (
          <div className="grid gap-2.5 sm:grid-cols-2">
            {sigs.map((signature) => <SignatureDisplay key={signature.id} dataUrl={signature.dataUrl} label={signature.label} />)}
          </div>
        )}
      </div>
    </div>
  );
}
