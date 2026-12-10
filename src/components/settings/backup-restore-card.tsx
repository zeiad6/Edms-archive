"use client";

import { useCallback, useRef, useState } from "react";
import {
  Download,
  Upload,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  FileArchive,
} from "lucide-react";
import { useLang } from "@/components/lang-provider";
import { t } from "@/lib/i18n";
import { Card } from "@/components/ui";
import { cn, formatBytes } from "@/lib/format";

interface PartInfo {
  id: string;
  name: string;
  size: number;
  count: number;
}

interface RestoreResponse {
  ok: boolean;
  needSelection?: boolean;
  manifest?: { parts: PartInfo[] };
  uploadToken?: string;
  applied?: string[];
  pendingRestart?: string[];
  restartInstructions?: string;
  error?: string;
}

type BusyState = null | "check" | "restore";

type Status = { kind: "ok" | "err"; text: string } | null;

/**
 * Backup & restore control card (client component — the settings page is
 * server-rendered, so the interactive parts live here).
 *
 * Backup uses a direct navigation to the streaming attachment endpoint; the
 * browser never buffers the generated ZIP in a Blob.
 *
 * Restore uploads the ZIP once. Phase 1 returns the manifest and a short-lived
 * upload token; phase 2 sends only that token, the selected parts and the
 * explicit restart confirmation.
 */
export function BackupRestoreCard() {
  useLang(); // re-render when the language toggles
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<BusyState>(null);
  const [parts, setParts] = useState<PartInfo[] | null>(null);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploadToken, setUploadToken] = useState<string | null>(null);
  const [restartConfirmed, setRestartConfirmed] = useState(false);
  const [status, setStatus] = useState<Status>(null);

  const doBackup = useCallback(() => {
    setStatus(null);
    const a = document.createElement("a");
    a.href = "/api/backup";
    a.download = "";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setStatus({ kind: "ok", text: t("بدأ تنزيل النسخة الاحتياطية") });
  }, []);

  const resetUpload = useCallback(() => {
    setParts(null);
    setChecked(new Set());
    setSelectedFile(null);
    setUploadToken(null);
    setRestartConfirmed(false);
    if (fileRef.current) fileRef.current.value = "";
  }, []);

  const onFileSelected = useCallback(async (file: File) => {
    if (!file) return;
    setSelectedFile(file);
    setParts(null);
    setChecked(new Set());
    setUploadToken(null);
    setRestartConfirmed(false);
    setStatus(null);
    setBusy("check");
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch("/api/restore", { method: "POST", body: fd });
      const data = (await res.json()) as RestoreResponse;
      if (!res.ok || !data.ok) {
        throw new Error(data.error || t("فشل تحليل ملف النسخة الاحتياطية"));
      }
      const list = data.manifest?.parts ?? [];
      if (list.length === 0) {
        throw new Error(t("لا توجد أجزاء قابلة للاستعادة في الملف"));
      }
      if (!data.uploadToken) {
        throw new Error(t("لم يصدر رمز رفع مؤقت؛ اختر الملف مجدداً"));
      }
      setParts(list);
      setChecked(new Set(list.map((p) => p.id)));
      setUploadToken(data.uploadToken);
    } catch (e) {
      setStatus({
        kind: "err",
        text: e instanceof Error ? t(e.message) : t("فشل تحليل ملف النسخة الاحتياطية"),
      });
      resetUpload();
    } finally {
      setBusy(null);
    }
  }, [resetUpload]);

  const doRestore = useCallback(async () => {
    if (!uploadToken || checked.size === 0) {
      setStatus({ kind: "err", text: t("لم يتم اختيار أي جزء للاستعادة") });
      return;
    }
    if (!restartConfirmed) {
      setStatus({ kind: "err", text: t("يلزم تأكيد الأجزاء المحددة وإعادة التشغيل") });
      return;
    }
    setBusy("restore");
    setStatus(null);
    try {
      const fd = new FormData();
      fd.append("uploadToken", uploadToken);
      for (const id of checked) fd.append("selectedParts", id);
      fd.append("confirmRestart", "true");
      const res = await fetch("/api/restore", { method: "POST", body: fd });
      const data = (await res.json()) as RestoreResponse;
      if (!res.ok || !data.ok) {
        throw new Error(data.error || t("فشلت الاستعادة"));
      }
      setStatus({
        kind: "ok",
        text: data.restartInstructions || t(
          "تم تجهيز الاستعادة فقط. أوقف الخادم ثم أعد تشغيل التطبيق لتطبيق الأجزاء المحددة."
        ),
      });
      resetUpload();
    } catch (e) {
      // The server consumes a claimed token on failure as well as success, so a
      // retry must start with a newly selected and uploaded ZIP.
      resetUpload();
      setStatus({
        kind: "err",
        text: e instanceof Error ? t(e.message) : t("فشلت الاستعادة"),
      });
    } finally {
      setBusy(null);
    }
  }, [uploadToken, checked, restartConfirmed, resetUpload]);

  function togglePart(id: string) {
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    // Confirmation always names the exact selection that will be staged.
    setRestartConfirmed(false);
  }

  const selectedParts = (parts ?? []).filter((part) => checked.has(part.id));
  const busyLabel = busy === "check"
    ? t("جاري تحليل الملف…")
    : busy === "restore"
      ? t("جاري تجهيز الاستعادة…")
      : null;

  return (
    <Card className="card-sheen p-5 sm:p-6">
      <h3 className="mb-2 flex items-center gap-2.5 text-sm font-bold text-foreground">
        <span className="icon-tile h-8 w-8 bg-primary/10 text-primary [&_svg]:h-4 [&_svg]:w-4"><Download className="h-4 w-4" /></span> {t("النسخ الاحتياطي والاستعادة")}
      </h3>
      <p className="mb-4 text-xs leading-6 text-muted-foreground">
        {t(
          "ينزّل ملف ZIP واحداً يحتوي قاعدة البيانات بالكامل وكل ملفات التخزين (المستندات والصور الممسوحة) مع ملف وصف (manifest) — احفظه على جهازك أو وسيط خارجي للاستعادة عند الحاجة."
        )}
      </p>

      {/* ---- Create backup -------------------------------------------------- */}
      <button
        type="button"
        onClick={doBackup}
        disabled={busy !== null}
        className="inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground shadow-md shadow-primary/25 transition-all duration-150 hover:-translate-y-px hover:bg-primary/90 hover:shadow-lg active:translate-y-0 disabled:cursor-not-allowed disabled:opacity-60"
      >
        <Download className="h-4 w-4" />
        {t("إنشاء نسخة احتياطية")}
      </button>

      {/* ---- Restore --------------------------------------------------------- */}
      <div className="mt-5 border-t border-border pt-4">
        <h4 className="mb-3 flex items-center gap-2 text-sm font-semibold text-foreground">
          <span className="icon-tile h-7 w-7 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 [&_svg]:h-3.5 [&_svg]:w-3.5"><Upload className="h-3.5 w-3.5" /></span> {t("استعادة نسخة احتياطية")}
        </h4>

        <label className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-border bg-card px-4 py-2.5 text-sm font-semibold text-foreground shadow-soft transition hover:border-primary/30 hover:bg-muted hover:shadow-card active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-60">
          <FileArchive className="h-4 w-4" />
          {t("اختيار ملف ZIP")}
          <input
            ref={fileRef}
            type="file"
            accept=".zip,application/zip"
            className="sr-only"
            disabled={busy !== null}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void onFileSelected(f);
            }}
          />
        </label>

        {selectedFile && (
          <div className="mt-3 text-xs text-muted-foreground">
            <span dir="ltr" className="tnum">{selectedFile.name}</span> ·{" "}
            {formatBytes(selectedFile.size)}
          </div>
        )}

        {parts && parts.length > 0 && (
          <div className="mt-4">
            <div className="mb-2 text-xs font-semibold text-foreground">
              {t("اختر الأجزاء المطلوب استعادتها:")}
            </div>
            <div className="space-y-1.5">
              {parts.map((p) => (
                <label
                  key={p.id}
                  className="flex cursor-pointer items-center gap-2.5 rounded-xl bg-muted/40 px-3 py-2.5 text-sm text-foreground shadow-soft ring-1 ring-inset ring-border/40 transition hover:bg-muted hover:shadow-card"
                >
                  <input
                    type="checkbox"
                    checked={checked.has(p.id)}
                    disabled={busy !== null}
                    onChange={() => togglePart(p.id)}
                    className="h-4 w-4 rounded border-border accent-primary"
                  />
                  <span className="flex-1 font-medium">{t(p.name || p.id)}</span>
                  <span className="text-[11px] text-muted-foreground tnum">
                    {formatBytes(p.size)} · {p.count} {t("ملف")}
                  </span>
                </label>
              ))}
            </div>
            <div className="mt-3 rounded-xl border border-amber-500/25 bg-amber-500/10 px-3 py-2.5 text-xs leading-6 text-foreground">
              <p>
                <span className="font-semibold">{t("الأجزاء المحددة:")} </span>
                {selectedParts.map((part) => t(part.name || part.id)).join("، ")}
              </p>
              <p className="mt-1 text-muted-foreground">
                {t("لن تُعدّل الملفات الحية الآن. سيُجهّز كل جزء محدد، ثم يُطبّق فقط بعد إيقاف الخادم وإعادة تشغيل التطبيق.")}
              </p>
              <label className="mt-2 flex cursor-pointer items-start gap-2.5 font-semibold">
                <input
                  type="checkbox"
                  checked={restartConfirmed}
                  disabled={busy !== null}
                  onChange={(event) => setRestartConfirmed(event.target.checked)}
                  className="mt-1 h-4 w-4 shrink-0 rounded border-border accent-primary"
                />
                <span>
                  {t("أؤكد اختيار الأجزاء المعروضة أعلاه وأوافق على تجهيز الاستعادة مع إيقاف الخادم وإعادة تشغيل التطبيق لتطبيقها.")}
                </span>
              </label>
            </div>
            <button
              type="button"
              onClick={doRestore}
              disabled={busy !== null || checked.size === 0 || !restartConfirmed}
              className="mt-3 inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white shadow-md shadow-emerald-600/25 transition-all duration-150 hover:-translate-y-px hover:bg-emerald-500 hover:shadow-lg active:translate-y-0 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {busy === "restore" ? (
                <RefreshCw className="h-4 w-4 animate-spin" />
              ) : (
                <Upload className="h-4 w-4" />
              )}
              {t("تجهيز استعادة الأجزاء المحددة")}
            </button>
          </div>
        )}

        {busyLabel && (
          <div className="mt-3 flex items-center gap-2 text-xs text-muted-foreground">
            <RefreshCw className="h-3.5 w-3.5 animate-spin" /> {busyLabel}
          </div>
        )}

        {status && (
          <div
            className={cn(
              "mt-3 flex items-start gap-2 rounded-xl px-3 py-2.5 text-xs font-medium shadow-soft ring-1 ring-inset",
              status.kind === "ok"
                ? "bg-emerald-500/10 text-emerald-700 ring-emerald-500/20 dark:text-emerald-400"
                : "bg-rose-500/10 text-rose-700 ring-rose-500/20 dark:text-rose-400"
            )}
            role="status"
          >
            {status.kind === "ok" ? (
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            ) : (
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            )}
            <span>{status.text}</span>
          </div>
        )}
      </div>
    </Card>
  );
}
