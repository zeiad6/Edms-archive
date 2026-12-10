"use client";
import { t } from "@/lib/i18n";
import { useLang } from "@/components/lang-provider";

import { useEffect, useState } from "react";
import { FileWarning, Loader2 } from "lucide-react";
import { isBrowserImage, isPdf, isTextPreviewable, isOfficeOnly } from "@/lib/format";

export const MAX_PDF_CANVAS_DIMENSION = 8192;
export const MAX_PDF_CANVAS_PIXELS = 16_000_000;

export interface BoundedCanvasMetrics {
  pixelWidth: number;
  pixelHeight: number;
  cssWidth: number;
  cssHeight: number;
  outputScale: number;
}

/** Cap DPR, each canvas dimension, and total backing-store allocation. */
export function boundedCanvasMetrics(width: number, height: number, dpr: number): BoundedCanvasMetrics {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return { pixelWidth: 1, pixelHeight: 1, cssWidth: 1, cssHeight: 1, outputScale: 1 };
  }
  const requestedScale = Math.min(2, Math.max(1, Number.isFinite(dpr) ? dpr : 1));
  const outputScale = Math.min(
    requestedScale,
    MAX_PDF_CANVAS_DIMENSION / width,
    MAX_PDF_CANVAS_DIMENSION / height,
    Math.sqrt(MAX_PDF_CANVAS_PIXELS / (width * height)),
  );
  return {
    pixelWidth: Math.max(1, Math.floor(width * outputScale)),
    pixelHeight: Math.max(1, Math.floor(height * outputScale)),
    cssWidth: Math.max(1, Math.floor(width)),
    cssHeight: Math.max(1, Math.floor(height)),
    outputScale,
  };
}

interface DestroyablePdfDocument {
  destroy(): Promise<void>;
}

/** A loading task that resolves after unmount must never retain its document. */
export async function adoptPdfDocumentIfCurrent<T extends DestroyablePdfDocument>(
  doc: T,
  cancelled: boolean,
  adopt: (doc: T) => void,
): Promise<boolean> {
  if (cancelled) {
    await doc.destroy().catch(() => {});
    return false;
  }
  adopt(doc);
  return true;
}

interface DocViewerContentProps {
  mime: string;
  ext?: string | null;
  url: string;
  download: string;
  title: string;
  pdfLoading: boolean;
  pdfError: string;
  zoom: number;
  rotation?: number;
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
  imageRef?: React.RefObject<HTMLImageElement | null>;
  pdfPageText?: string;
  pageNum?: number;
  numPages?: number;
}

function PdfErrorState({ error, download }: { error: string; download: string }) {
  return (
    <div className="flex flex-col items-center gap-4 p-6 text-center text-slate-300">
      <FileWarning className="h-12 w-12" />
      <p className="text-sm">{error}</p>
      <a
        href={download}
        className="rounded-xl bg-white/10 px-5 py-2.5 text-sm font-semibold text-white shadow-soft transition hover:bg-white/20 active:scale-[0.98]"
      >{t("تنزيل الملف بدلاً من ذلك")}</a>
    </div>
  );
}

function ViewerTextPreview({ url, title }: { url: string; title: string }) {
  const [text, setText] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    setText(null);
    setFailed(false);
    fetch(url, { signal: controller.signal, credentials: "same-origin" })
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.text();
      })
      .then((value) => setText(value.slice(0, 500_000)))
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          console.error("[text-preview] load failed:", error);
          setFailed(true);
        }
      });
    return () => controller.abort();
  }, [url]);

  if (failed) {
    return <p className="text-sm text-slate-300">{t("تعذّر تحميل المعاينة النصية — نزّل الملف لعرضه")}</p>;
  }
  if (text === null) {
    return (
      <div className="flex flex-col items-center gap-3 text-slate-300" role="status">
        <Loader2 className="h-10 w-10 animate-spin" />
        <p className="text-sm">{t("جارٍ تحميل المعاينة...")}</p>
      </div>
    );
  }
  return (
    <pre
      dir="auto"
      aria-label={t("معاينة نصية: {x}", { x: title })}
      className="max-h-full w-full max-w-4xl overflow-auto whitespace-pre-wrap break-words rounded-2xl bg-white p-6 text-right text-sm leading-8 text-slate-900 shadow-pop ring-1 ring-white/20 sm:p-8"
    >
      {text}
    </pre>
  );
}

export function DocViewerContent({
  mime,
  ext,
  url,
  download,
  title,
  pdfLoading,
  pdfError,
  zoom,
  rotation = 0,
  canvasRef,
  imageRef,
  pdfPageText = "",
  pageNum = 1,
  numPages = 0,
}: DocViewerContentProps) {
  useLang();
  const normalizedExt = (ext || "").toLowerCase();
  const textAlternativeId = `pdf-page-text-${pageNum}`;
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-4 sm:p-6">
      {isPdf(mime) ? (
        pdfLoading ? (
          <div className="flex flex-col items-center gap-3 text-slate-300" role="status">
            <Loader2 className="h-10 w-10 animate-spin" />
            <p className="text-sm">{t("جارٍ تحميل المستند...")}</p>
          </div>
        ) : pdfError ? (
          <PdfErrorState error={pdfError} download={download} />
        ) : (
          <div className="flex min-w-0 flex-col items-center gap-3">
            <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">
              {t("الصفحة {a} من {b}", { a: pageNum, b: numPages })}
            </p>
            <canvas
              ref={canvasRef}
              role="img"
              aria-label={`${title} — ${t("الصفحة")} ${pageNum}`}
              aria-describedby={textAlternativeId}
              className="rounded-xl bg-white shadow-pop ring-1 ring-white/20"
            />
            <details className="w-full max-w-3xl rounded-xl bg-white/10 px-4 py-2 text-slate-200">
              <summary className="cursor-pointer text-xs font-medium">
                {t("النص البديل للصفحة الحالية")}
              </summary>
              <pre
                id={textAlternativeId}
                dir="auto"
                className="mt-2 max-h-56 overflow-auto whitespace-pre-wrap break-words text-xs leading-6"
              >
                {pdfPageText || t("لا يتوفر نص قابل للتحديد لهذه الصفحة؛ قد تكون صورة ممسوحة ضوئياً.")}
              </pre>
            </details>
          </div>
        )
      ) : isBrowserImage(mime, normalizedExt) ? (
        // eslint-disable-next-line @next/next/no-img-element -- dynamic uploaded document: blob/API URL, unknown dimensions, zoom via CSS transform
        <img
          ref={imageRef}
          src={url}
          alt={title}
          style={{ transform: `scale(${zoom}) rotate(${rotation}deg)` }}
          className="max-h-full max-w-full origin-center rounded-xl bg-white shadow-pop ring-1 ring-white/20 transition-transform"
        />
      ) : isTextPreviewable(mime, normalizedExt) ? (
        <ViewerTextPreview url={url} title={title} />
      ) : (
        <div className="flex max-w-md flex-col items-center gap-4 p-6 text-center text-slate-300">
          <FileWarning className="h-12 w-12" />
          <p className="text-sm leading-6">
            {isOfficeOnly(normalizedExt)
              ? t("لا يدعم المتصفح عرض ملفات Word و Excel مباشرة — نزّل الملف لفتحه في التطبيق المناسب")
              : t("لا يمكن عرض هذا النوع من الملفات داخل المتصفح")}
          </p>
          <a
            href={download}
            className="rounded-xl bg-white/10 px-5 py-2.5 text-sm font-semibold text-white shadow-soft transition hover:bg-white/20 active:scale-[0.98]"
          >{t("تنزيل الملف")}</a>
        </div>
      )}
    </div>
  );
}
