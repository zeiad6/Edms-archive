"use client";
import { t } from "@/lib/i18n";
import { useLang } from "@/components/lang-provider";

import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Barcode, ChevronDown, ChevronUp, GripVertical, Loader2, Trash2 } from "lucide-react";
import { cn } from "@/lib/format";
import type { ScannedPage } from "@/hooks/use-page-manager";

interface PagesGridProps {
  pages: ScannedPage[];
  dragIdx: number | null;
  onDragStart: (idx: number) => void;
  onDragOver: (e: React.DragEvent, idx: number) => void;
  onDragEnd: () => void;
  /** Move a page from `fromIdx` to `toIdx` (used by the up/down buttons). */
  onMovePage: (fromIdx: number, toIdx: number) => void;
  onRemovePage: (id: string) => void;
}

const CONFIRM_RESET_MS = 3000;

/**
 * Draggable thumbnail grid of scanned pages.
 *
 * - Page number + barcode badge (top), order actions (bottom).
 * - Delete uses a two-step inline confirm (first tap arms, second deletes)
 *   so accidental taps never lose a page.
 * - Up/down buttons provide an accessible + touch fallback when HTML5
 *   drag & drop is unavailable (iOS, keyboard users).
 */
export function PagesGrid({
  pages,
  dragIdx,
  onDragStart,
  onDragOver,
  onDragEnd,
  onMovePage,
  onRemovePage,
}: PagesGridProps) {
  useLang(); // re-render on language toggle
  /** ID of the page whose delete button is currently armed for confirmation. */
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const confirmTimer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (confirmTimer.current) window.clearTimeout(confirmTimer.current);
    },
    [],
  );

  const resetConfirm = () => {
    if (confirmTimer.current) window.clearTimeout(confirmTimer.current);
    confirmTimer.current = null;
    setConfirmId(null);
  };

  /** Arm the confirm state, or delete when the same page is confirmed again. */
  function handleDeleteClick(id: string) {
    if (confirmId === id) {
      onRemovePage(id);
      resetConfirm();
    } else {
      setConfirmId(id);
      if (confirmTimer.current) window.clearTimeout(confirmTimer.current);
      confirmTimer.current = window.setTimeout(resetConfirm, CONFIRM_RESET_MS);
    }
  }

  /** Move one step via the up/down buttons (clamped to list bounds). */
  function handleMovePage(fromIdx: number, toIdx: number) {
    if (toIdx < 0 || toIdx >= pages.length) return;
    onMovePage(fromIdx, toIdx);
    resetConfirm();
  }

  return (
    <section aria-label={t("الصفحات الممسوحة — {n}", { n: pages.length })} className="card-sheen rounded-2xl border border-border bg-card p-4 shadow-card sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
        <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
          <span className="flex h-6 w-6 items-center justify-center rounded-md bg-muted text-muted-foreground">
            <GripVertical className="h-3.5 w-3.5" />
          </span>
          {t("اسحب المقبض لإعادة الترتيب أو استخدم الأسهم —")}{" "}
          <span className="tnum rounded-full bg-primary/10 px-2 py-0.5 font-bold text-primary">{pages.length}</span>{" "}
          {t(pages.length === 1 ? "صفحة" : "صفحات")}
        </div>
        <p className="text-[11px] text-muted-foreground/80">{t("الترتيب هنا هو ترتيب الصفحات في المستند النهائي")}</p>
      </div>
      <div className="mt-4 grid grid-cols-2 gap-3.5 sm:grid-cols-3 sm:gap-4 md:grid-cols-4">
        {pages.map((page, idx) => {
          const isConfirming = confirmId === page.id;
          const isDragging = dragIdx === idx;
          return (
            <div
              key={page.id}
              draggable
              onDragStart={() => {
                resetConfirm();
                onDragStart(idx);
              }}
              onDragOver={(e) => onDragOver(e, idx)}
              onDragEnd={onDragEnd}
              aria-label={t("صفحة {i} من {n}", { i: idx + 1, n: pages.length })}
              className={cn(
                "group relative overflow-hidden rounded-2xl border bg-muted shadow-card transition duration-200 hover:-translate-y-0.5 hover:border-primary/50 hover:shadow-pop focus-within:border-primary/50 focus-within:ring-2 focus-within:ring-ring/30",
                isDragging ? "border-primary/60 opacity-50 ring-2 ring-primary/30" : "border-border",
              )}
            >
              {/* Page number + order indicator */}
              <div className="absolute left-1.5 top-1.5 z-10 flex items-center gap-1 rounded-md bg-black/65 px-1.5 py-0.5 text-[10px] font-bold text-white backdrop-blur">
                <GripVertical className="h-3 w-3 text-white/60" />
                <span className="tnum">{idx + 1} / {pages.length}</span>
              </div>

              {page.simulated && (
                <div className="absolute right-1.5 top-1.5 z-10 inline-flex items-center gap-1 rounded-md bg-amber-500 px-1.5 py-0.5 text-[10px] font-bold text-amber-950 shadow-sm">
                  <AlertTriangle className="h-3 w-3" />
                  {t("محاكاة")}
                </div>
              )}
              {page.barcodePending && (
                <div role="status" aria-label={t("جارٍ فحص باركود صفحة {i}", { i: idx + 1 })} className={cn("absolute right-1.5 z-10 rounded-md bg-black/65 p-1 text-white", page.simulated ? "top-8" : "top-1.5")}>
                  <Loader2 className="h-3 w-3 animate-spin" />
                </div>
              )}

              {/* Barcode badge */}
              {page.barcode && (
                <div className={cn("absolute right-1.5 z-10 flex max-w-[55%] items-center gap-1 rounded-md bg-emerald-500/90 px-1.5 py-0.5 text-[10px] font-semibold text-white shadow-sm backdrop-blur", page.simulated ? "top-8" : "top-1.5")}>
                  <Barcode className="h-3 w-3 shrink-0" />
                  <span className="truncate" title={page.barcode.text}>
                    {page.barcode.text.slice(0, 12)}
                    {page.barcode.text.length > 12 ? "…" : ""}
                  </span>
                </div>
              )}

              {/* Move up / down (accessible + touch fallback) */}
              <div className="absolute bottom-1.5 left-1.5 z-10 flex gap-1 opacity-100 transition sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100">
                <button
                  type="button"
                  draggable={false}
                  disabled={idx === 0}
                  onClick={() => handleMovePage(idx, idx - 1)}
                  title={t("تحريك لأعلى")}
                  aria-label={t("تحريك صفحة {i} لأعلى", { i: idx + 1 })}
                  className="flex h-6 w-6 items-center justify-center rounded-md bg-black/65 text-white backdrop-blur transition hover:bg-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white disabled:cursor-not-allowed disabled:opacity-30"
                >
                  <ChevronUp className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  draggable={false}
                  disabled={idx === pages.length - 1}
                  onClick={() => handleMovePage(idx, idx + 1)}
                  title={t("تحريك لأسفل")}
                  aria-label={t("تحريك صفحة {i} لأسفل", { i: idx + 1 })}
                  className="flex h-6 w-6 items-center justify-center rounded-md bg-black/65 text-white backdrop-blur transition hover:bg-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white disabled:cursor-not-allowed disabled:opacity-30"
                >
                  <ChevronDown className="h-3 w-3" />
                </button>
              </div>

              {/* Delete with two-step confirm — always visible (touch-friendly) */}
              <button
                type="button"
                draggable={false}
                onClick={() => handleDeleteClick(page.id)}
                title={isConfirming ? t("اضغط مرة أخرى للتأكيد") : t("حذف الصفحة")}
                aria-label={
                  isConfirming
                    ? t("تأكيد حذف صفحة {i}", { i: idx + 1 })
                    : t("حذف صفحة {i}", { i: idx + 1 })
                }
                className={cn(
                  "absolute bottom-1.5 right-1.5 z-10 inline-flex h-6 min-w-6 items-center justify-center gap-1 rounded-md px-1.5 text-[10px] font-semibold text-white shadow-sm backdrop-blur transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white",
                  isConfirming
                    ? "bg-rose-600 hover:bg-rose-700"
                    : "bg-black/65 opacity-100 hover:bg-rose-600 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100",
                )}
              >
                {isConfirming ? t("تأكيد؟") : <Trash2 className="h-3 w-3" />}
              </button>

              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={page.dataUrl}
                alt={page.simulated ? t("صفحة محاكاة تجريبية {i}", { i: idx + 1 }) : t("صفحة {i}", { i: idx + 1 })}
                loading="lazy"
                draggable={false}
                className="aspect-[3/4] h-36 w-full bg-white object-cover"
              />
            </div>
          );
        })}
      </div>
    </section>
  );
}
