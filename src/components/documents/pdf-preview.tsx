"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { t } from "@/lib/i18n";
import { useLang } from "@/components/lang-provider";
import type * as pdfjsLib from "pdfjs-dist";
import {
  ChevronLeft,
  ChevronRight,
  Download,
  FileText,
  FileWarning,
  Loader2,
} from "lucide-react";
import {
  adoptPdfDocumentIfCurrent,
  boundedCanvasMetrics,
} from "@/components/documents/doc-viewer-content";

export const MAX_BASE64_PDF_BYTES = 32 * 1024 * 1024;

export interface PdfDataMetadata {
  size: number;
  supportsRanges: boolean;
}

/** Metadata uses HEAD, so no PDF bytes are buffered just to learn its size. */
export async function fetchPdfDataMetadata(id: number, signal?: AbortSignal): Promise<PdfDataMetadata> {
  const response = await fetch(`/api/documents/${id}/pdf-data`, {
    method: "HEAD",
    credentials: "same-origin",
    signal,
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const sizeHeader = response.headers.get("X-PDF-Size") ?? response.headers.get("Content-Length");
  if (sizeHeader === null) throw new Error("Missing PDF size");
  const size = Number(sizeHeader);
  if (!Number.isSafeInteger(size) || size < 0) throw new Error("Invalid PDF size");
  return { size, supportsRanges: response.headers.get("Accept-Ranges")?.toLowerCase() === "bytes" };
}

export function decodeBase64Pdf(data: string): Uint8Array {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/** Responsive PDF preview with ranged loading, bounded canvases and text alternatives. */
export function PdfPreview({
  id,
  url,
  title,
  downloadUrl,
}: {
  id: number;
  /** Direct file URL — used only for the open-in-new-window link. */
  url: string;
  title: string;
  downloadUrl: string;
}) {
  const [pdf, setPdf] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [pageNum, setPageNum] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [rendering, setRendering] = useState(false);
  const [pageText, setPageText] = useState("");

  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const pdfRef = useRef<pdfjsLib.PDFDocumentProxy | null>(null);
  const loadingTaskRef = useRef<pdfjsLib.PDFDocumentLoadingTask | null>(null);
  const renderTaskRef = useRef<pdfjsLib.RenderTask | null>(null);
  const roRef = useRef<ResizeObserver | null>(null);
  const [contentWidth, setContentWidth] = useState(0);
  useLang();
  const pageTextId = `pdf-preview-page-text-${id}`;

  const observeContainer = useCallback((element: HTMLDivElement | null) => {
    roRef.current?.disconnect();
    roRef.current = null;
    containerRef.current = element;
    if (!element) return;
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? 0;
      if (width > 0) setContentWidth(width);
    });
    observer.observe(element);
    roRef.current = observer;
  }, []);

  useEffect(() => () => roRef.current?.disconnect(), []);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    setLoading(true);
    setError("");
    setPdf(null);
    setPageText("");
    setNumPages(0);
    setPageNum(1);

    void (async () => {
      try {
        const pdfjs = await import("pdfjs-dist");
        if (cancelled) return;
        pdfjs.GlobalWorkerOptions.workerSrc = new URL(
          "./pdf.worker.min.mjs",
          import.meta.url,
        ).toString();
        const metadata = await fetchPdfDataMetadata(id, controller.signal);
        if (cancelled) return;

        let doc: pdfjsLib.PDFDocumentProxy;
        let binaryTask: pdfjsLib.PDFDocumentLoadingTask | null = null;
        try {
          binaryTask = pdfjs.getDocument({
            url: `/api/documents/${id}/pdf-data?binary=1`,
            withCredentials: true,
            rangeChunkSize: 64 * 1024,
            disableAutoFetch: true,
            disableStream: false,
            ...(metadata.supportsRanges ? {} : { disableRange: true }),
          });
          if (cancelled) {
            await binaryTask.destroy().catch(() => {});
            return;
          }
          loadingTaskRef.current = binaryTask;
          doc = await binaryTask.promise;
        } catch (binaryError) {
          if (cancelled) return;
          if (binaryTask) await binaryTask.destroy().catch(() => {});
          loadingTaskRef.current = null;
          // Only small documents may use the IDM-compatible base64 fallback.
          if (metadata.size > MAX_BASE64_PDF_BYTES) throw binaryError;
          const response = await fetch(`/api/documents/${id}/pdf-data`, {
            credentials: "same-origin",
            signal: controller.signal,
          });
          const body = await response.json().catch(() => null) as
            | { data?: string; error?: string }
            | null;
          if (!response.ok || !body?.data) throw new Error(body?.error || `HTTP ${response.status}`);
          if (cancelled) return;
          const fallbackTask = pdfjs.getDocument({ data: decodeBase64Pdf(body.data) });
          loadingTaskRef.current = fallbackTask;
          doc = await fallbackTask.promise;
        }

        await adoptPdfDocumentIfCurrent(doc, cancelled, (current) => {
          pdfRef.current = current;
          setPdf(current);
          setNumPages(current.numPages);
        });
      } catch (loadError: unknown) {
        if (!cancelled) {
          console.error("[pdf-preview] load failed:", loadError);
          setError(t("تعذّر عرض ملف PDF داخل المتصفح"));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
      try {
        renderTaskRef.current?.cancel();
      } catch {
        // Document teardown also cancels page rendering.
      }
      renderTaskRef.current = null;
      const task = loadingTaskRef.current;
      loadingTaskRef.current = null;
      if (task) void task.destroy().catch(() => {});
      else void pdfRef.current?.destroy().catch(() => {});
      pdfRef.current = null;
    };
  }, [id]);

  useEffect(() => {
    if (!pdf || !canvasRef.current || contentWidth <= 0) return;
    let cancelled = false;
    setRendering(true);
    setPageText("");
    try {
      renderTaskRef.current?.cancel();
    } catch {
      // Previous rendering already completed.
    }

    void (async () => {
      const page = await pdf.getPage(pageNum);
      let task: pdfjsLib.RenderTask | null = null;
      try {
        if (cancelled || !canvasRef.current) return;
        const base = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: contentWidth / base.width });
        const canvas = canvasRef.current;
        const context = canvas.getContext("2d");
        if (!context) return;
        const metrics = boundedCanvasMetrics(
          viewport.width,
          viewport.height,
          window.devicePixelRatio || 1,
        );
        canvas.width = metrics.pixelWidth;
        canvas.height = metrics.pixelHeight;
        canvas.style.width = `${metrics.cssWidth}px`;
        canvas.style.height = `${metrics.cssHeight}px`;
        context.setTransform(metrics.outputScale, 0, 0, metrics.outputScale, 0, 0);
        context.fillStyle = "#ffffff";
        context.fillRect(0, 0, viewport.width, viewport.height);
        task = page.render({ canvasContext: context, viewport });
        renderTaskRef.current = task;
        const [textContent] = await Promise.all([page.getTextContent(), task.promise]);
        if (!cancelled) {
          setPageText(textContent.items
            .map((item) => ("str" in item ? item.str : ""))
            .join(" ")
            .trim()
            .slice(0, 50_000));
        }
      } catch (renderError: unknown) {
        if (!cancelled && (renderError as { name?: string })?.name !== "RenderingCancelledException") {
          setError(t("تعذّر عرض هذه الصفحة"));
        }
      } finally {
        page.cleanup();
        if (!cancelled) {
          if (renderTaskRef.current === task) renderTaskRef.current = null;
          setRendering(false);
        }
      }
    })().catch(() => {
      if (!cancelled) setRendering(false);
    });

    return () => {
      cancelled = true;
      try {
        renderTaskRef.current?.cancel();
      } catch {
        // The loading task may already be destroyed.
      }
      renderTaskRef.current = null;
    };
  }, [pdf, pageNum, contentWidth]);

  const gotoPage = useCallback((n: number) => {
    setPageNum(Math.max(1, Math.min(numPages, n)));
  }, [numPages]);

  if (loading) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-muted/30 p-6" role="status">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
        <p className="text-xs text-muted-foreground">{t("جارٍ تحميل مستند PDF...")}</p>
      </div>
    );
  }

  if (error || !pdf) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-muted/30 p-6 text-center">
        <FileWarning className="h-12 w-12 text-muted-foreground" />
        <p className="text-sm font-medium text-foreground">{error || t("تعذّر عرض الملف")}</p>
        <div className="flex flex-wrap items-center justify-center gap-2">
          <a
            href={downloadUrl}
            className="inline-flex items-center gap-1.5 rounded-xl bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground transition hover:opacity-90"
          >
            <Download className="h-3.5 w-3.5" />
            {t("تنزيل الملف")}
          </a>
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-card px-4 py-2 text-xs font-medium text-foreground transition hover:bg-muted"
          >
            <FileText className="h-3.5 w-3.5" />
            {t("فتح في نافذة جديدة")}
          </a>
        </div>
      </div>
    );
  }

  return (
    <div ref={observeContainer} className="relative flex h-full w-full flex-col overflow-hidden bg-muted/30">
      <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {t("الصفحة {a} من {b}", { a: pageNum, b: numPages })}
      </p>
      <div className="flex min-h-0 flex-1 items-start justify-center overflow-auto p-3">
        <div className="flex min-w-0 flex-col items-center gap-2">
          <canvas
            ref={canvasRef}
            role="img"
            aria-label={`${title} — ${t("صفحة")} ${pageNum} / ${numPages}`}
            aria-describedby={pageTextId}
            className="shrink-0 rounded-md bg-white shadow-lg"
          />
          <details className="w-full rounded-md bg-card px-3 py-2 text-xs">
            <summary className="cursor-pointer">{t("النص البديل للصفحة الحالية")}</summary>
            <pre
              id={pageTextId}
              dir="auto"
              className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words leading-6"
            >
              {pageText || t("لا يتوفر نص قابل للتحديد لهذه الصفحة؛ قد تكون صورة ممسوحة ضوئياً.")}
            </pre>
          </details>
        </div>
      </div>
      {rendering && (
        <div className="pointer-events-none absolute inset-x-0 top-2 flex justify-center" role="status">
          <span className="rounded-full bg-black/55 px-3 py-1 text-[11px] text-white backdrop-blur">
            {t("جارٍ رسم الصفحة...")}
          </span>
        </div>
      )}
      <div className="flex items-center justify-between gap-2 border-t border-border bg-card/90 px-3 py-2 backdrop-blur">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => gotoPage(pageNum - 1)}
            disabled={pageNum <= 1}
            aria-label={t("الصفحة السابقة")}
            className="rounded-lg p-1.5 text-muted-foreground transition hover:bg-muted hover:text-foreground disabled:opacity-30"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
          <span className="tnum min-w-14 text-center text-xs font-semibold text-foreground">
            {pageNum} / {numPages}
          </span>
          <button
            type="button"
            onClick={() => gotoPage(pageNum + 1)}
            disabled={pageNum >= numPages}
            aria-label={t("الصفحة التالية")}
            className="rounded-lg p-1.5 text-muted-foreground transition hover:bg-muted hover:text-foreground disabled:opacity-30"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
        </div>
        <div className="flex items-center gap-1.5">
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={t("فتح في نافذة جديدة")}
            title={t("فتح في نافذة جديدة")}
            className="rounded-lg p-1.5 text-muted-foreground transition hover:bg-muted hover:text-foreground"
          >
            <FileText className="h-3.5 w-3.5" />
          </a>
          <a
            href={downloadUrl}
            aria-label={t("تنزيل")}
            title={t("تنزيل")}
            className="rounded-lg bg-primary p-1.5 text-primary-foreground transition hover:opacity-90"
          >
            <Download className="h-3.5 w-3.5" />
          </a>
        </div>
      </div>
    </div>
  );
}
