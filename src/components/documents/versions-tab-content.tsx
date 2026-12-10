"use client";

import { useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { UploadVersion } from "@/components/upload-version";
import { restoreVersion } from "@/actions/versions";
import { formatBytes, timeAgo, cn } from "@/lib/format";
import { t } from "@/lib/i18n";
import { useLang } from "@/components/lang-provider";

interface VersionItem {
  v: {
    id: number;
    version: number;
    fileSize: number;
    createdAt: Date | string;
    note: string | null;
  };
  uploaderName: string | null;
}

export function VersionsTabContent({
  versions,
  docId,
  canWrite,
  currentVersion,
}: {
  versions: VersionItem[];
  docId: number;
  canWrite: boolean;
  currentVersion: number;
}) {
  useLang(); // re-render on language toggle
  const { lang } = useLang();
  const router = useRouter();
  const submitting = useRef(false);
  const [pendingVersionId, setPendingVersionId] = useState<number | null>(null);
  const [error, setError] = useState<{ id: number; message: string } | null>(null);

  async function restore(event: FormEvent<HTMLFormElement>, version: number) {
    event.preventDefault();
    if (submitting.current) return;
    const question = lang === "en"
      ? `Restore version ${version} as a new current version? The current file will remain in version history.`
      : `هل تريد استرجاع الإصدار ${version} كإصدار حالي جديد؟ سيبقى الملف الحالي محفوظاً في سجل الإصدارات.`;
    if (!window.confirm(question)) return;

    const formData = new FormData(event.currentTarget);
    submitting.current = true;
    setPendingVersionId(Number(formData.get("versionId")));
    setError(null);
    try {
      await restoreVersion(formData);
      router.refresh();
    } catch (cause) {
      const versionId = Number(formData.get("versionId"));
      const message = cause instanceof Error ? cause.message : "";
      setError({
        id: versionId,
        message: message && /[\u0600-\u06ff]/.test(message)
          ? t(message)
          : lang === "en"
            ? "The version could not be restored. Please try again."
            : "تعذّر استرجاع الإصدار. حاول مرة أخرى.",
      });
    } finally {
      submitting.current = false;
      setPendingVersionId(null);
    }
  }

  return (
    <div className="space-y-3 px-1 pb-1 pt-4">
      <UploadVersion docId={docId} canWrite={canWrite} />
      <div className="space-y-2">
        {versions.map((ver, idx) => {
          const isCurrent = ver.v.version === currentVersion && idx === 0;
          const pending = pendingVersionId !== null;
          return (
            <div
              key={ver.v.id}
              className={cn(
                "rounded-xl border bg-card px-3.5 py-3 shadow-soft transition hover:shadow-card",
                isCurrent ? "border-primary/30 ring-1 ring-primary/10" : "border-border",
              )}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-bold text-foreground">{t("الإصدار {n}", { n: ver.v.version })}</span>
                    {isCurrent && (
                      <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-600 ring-1 ring-inset ring-emerald-500/20 dark:text-emerald-400">{t("الحالي")}</span>
                    )}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground">
                    <span className="tnum">{formatBytes(ver.v.fileSize)}</span>
                    {ver.uploaderName && <span>{t("بواسطة {n}", { n: ver.uploaderName })}</span>}
                    <span>{timeAgo(ver.v.createdAt)}</span>
                  </div>
                  {ver.v.note && (
                    <div className="mt-1.5 text-xs italic text-muted-foreground/80">&ldquo;{ver.v.note}&rdquo;</div>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <a
                    href={`/api/documents/${docId}/versions/${ver.v.id}/file`}
                    download
                    className="rounded-lg px-2.5 py-1.5 text-xs font-medium text-primary transition hover:bg-primary/10"
                  >{t("تنزيل")}</a>
                  {!isCurrent && canWrite && (
                    <form onSubmit={(event) => void restore(event, ver.v.version)} aria-busy={pendingVersionId === ver.v.id}>
                      <input type="hidden" name="documentId" value={docId} />
                      <input type="hidden" name="versionId" value={ver.v.id} />
                      <button
                        type="submit"
                        disabled={pending}
                        className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium text-amber-600 transition hover:bg-amber-500/10 disabled:cursor-wait disabled:opacity-60 dark:text-amber-400"
                      >
                        {pendingVersionId === ver.v.id && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                        {pendingVersionId === ver.v.id
                          ? lang === "en" ? "Restoring…" : "جارٍ الاسترجاع…"
                          : t("استرجاع")}
                      </button>
                    </form>
                  )}
                </div>
              </div>
              {error?.id === ver.v.id && (
                <p role="alert" className="mt-2 rounded-lg bg-danger/10 px-3 py-2 text-xs text-danger">{error.message}</p>
              )}
            </div>
          );
        })}
        {versions.length === 0 && <p className="text-xs text-muted-foreground">{t("لا توجد إصدارات.")}</p>}
      </div>
    </div>
  );
}
