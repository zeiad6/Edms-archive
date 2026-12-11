"use client";
import { t } from "@/lib/i18n";
import { useLang } from "@/components/lang-provider";

import { useEffect, useRef, useState } from "react";
import { Download, Eye } from "lucide-react";
import type * as pdfjsLib from "pdfjs-dist";
import * as Dialog from "@radix-ui/react-dialog";

import { isPdf } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { DocumentDeleteDialog } from "@/components/documents/document-delete-dialog";
import {
  adoptPdfDocumentIfCurrent,
  boundedCanvasMetrics,
  DocViewerContent,
} from "@/components/documents/doc-viewer-content";
import {
  clampViewerZoom,
  DocViewerToolbar,
  nextClockwiseRotation,
  zoomForRenderedWidth,
} from "@/components/documents/doc-viewer-toolbar";

interface PdfViewerResources {
  renderTask: Pick<pdfjsLib.RenderTask, "cancel"> | null;
  loadingTask: Pick<pdfjsLib.PDFDocumentLoadingTask, "destroy"> | null;
  pdfDoc: Pick<pdfjsLib.PDFDocumentProxy, "destroy"> | null;
}

/** Release the canvas backing store without reading a mutable ref during cleanup. */
export function resetCanvasBackingStore(canvas: HTMLCanvasElement | null): void {
  if (!canvas) return;
  canvas.width = 1;
  canvas.height = 1;
}

/** Cancel rendering before destroying the task/document that owns its pages. */
export async function releasePdfViewerResources({
  renderTask,
  loadingTask,
  pdfDoc,
}: PdfViewerResources): Promise<void> {
  try {
    renderTask?.cancel();
  } catch {
    // Rendering may already have completed or been cancelled by pdf.js.
  }
  try {
    // A loading task owns its document; destroying both would double-destroy it.
    if (loadingTask) await loadingTask.destroy();
    else if (pdfDoc) await pdfDoc.destroy();
  } catch {
    // Teardown is best-effort during unmount and document replacement.
  }
}

function PdfThumbnailItem({
  pdfDoc,
  pageNumber,
  active,
  matched,
  onSelect,
}: {
  pdfDoc: pdfjsLib.PDFDocumentProxy;
  pageNumber: number;
  active: boolean;
  matched: boolean;
  onSelect: (n: number) => void;
}) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const thumbCanvasRef = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(false);

  // Older engines still get a small active-page window instead of rendering
  // every page. Modern engines continuously release off-screen thumbnails.
  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") setVisible(active);
  }, [active]);

  useEffect(() => {
    const button = buttonRef.current;
    if (!button || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => setVisible(entries.some((entry) => entry.isIntersecting)),
      { root: button.closest("aside"), rootMargin: "160px 0px" },
    );
    observer.observe(button);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!visible) {
      // Do not leave a backing store allocated for an off-screen canvas.
      const canvas = thumbCanvasRef.current;
      if (canvas) {
        canvas.width = 1;
        canvas.height = 1;
      }
      return;
    }
    let cancelled = false;
    let task: pdfjsLib.RenderTask | null = null;

    void (async () => {
      const page = await pdfDoc.getPage(pageNumber);
      try {
        if (cancelled || !thumbCanvasRef.current) return;
        const canvas = thumbCanvasRef.current;
        const context = canvas.getContext("2d");
        if (!context) return;
        const viewport = page.getViewport({ scale: 0.22 });
        const metrics = boundedCanvasMetrics(viewport.width, viewport.height, 1);
        canvas.width = metrics.pixelWidth;
        canvas.height = metrics.pixelHeight;
        canvas.style.width = `${metrics.cssWidth}px`;
        canvas.style.height = `${metrics.cssHeight}px`;
        context.setTransform(metrics.outputScale, 0, 0, metrics.outputScale, 0, 0);
        task = page.render({ canvasContext: context, viewport });
        await task.promise;
      } catch (error: unknown) {
        if ((error as { name?: string })?.name !== "RenderingCancelledException") {
          // A thumbnail is supplementary; the current page remains usable.
        }
      } finally {
        page.cleanup();
      }
    })().catch(() => {});

    return () => {
      cancelled = true;
      try {
        task?.cancel();
      } catch {
        // Already completed or destroyed with its document.
      }
    };
  }, [pdfDoc, pageNumber, visible]);

  return (
    <button
      ref={buttonRef}
      type="button"
      onClick={() => onSelect(pageNumber)}
      aria-pressed={active}
      aria-current={active ? "page" : undefined}
      aria-label={`${t("صفحة")} ${pageNumber}${matched ? ` — ${t("تحتوي على نتيجة بحث")}` : ""}`}
      className={`group flex w-full flex-col items-center gap-1.5 rounded-xl p-2 text-xs transition ${
        active
          ? "bg-indigo-600/30 text-white ring-2 ring-indigo-400"
          : matched
            ? "bg-amber-500/20 text-amber-200 ring-1 ring-amber-400/60 hover:bg-amber-500/30"
            : "bg-white/5 text-slate-300 hover:bg-white/10"
      }`}
    >
      <canvas
        ref={thumbCanvasRef}
        width={1}
        height={1}
        aria-hidden="true"
        className={visible
          ? "max-w-full rounded bg-white shadow-sm"
          : "h-28 w-full rounded bg-white/10 shadow-sm"}
      />
      <span className="tnum text-[11px] font-medium">{t("صفحة")} {pageNumber}</span>
    </button>
  );
}

export function DocViewer({
  id,
  mime,
  ext,
  title,
  onClose,
}: {
  id: number;
  mime: string;
  ext?: string | null;
  title: string;
  onClose: () => void;
}) {
  useLang();
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [showThumbnails, setShowThumbnails] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [matchingPages, setMatchingPages] = useState<number[]>([]);
  const [matchIdx, setMatchIdx] = useState(0);

  const url = `/api/documents/${id}/file`;
  const download = `/api/documents/${id}/file?download=1`;

  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [pageNum, setPageNum] = useState(1);
  const [pdfLoading, setPdfLoading] = useState(false);
  const [pdfError, setPdfError] = useState("");
  const [pdfPageText, setPdfPageText] = useState("");
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const pdfDocRef = useRef<pdfjsLib.PDFDocumentProxy | null>(null);
  const loadingTaskRef = useRef<pdfjsLib.PDFDocumentLoadingTask | null>(null);
  const renderTaskRef = useRef<pdfjsLib.RenderTask | null>(null);
  const pageTextsRef = useRef<Map<number, string>>(new Map());

  useEffect(() => {
    if (!isPdf(mime)) return;
    let cancelled = false;
    setPdfLoading(true);
    setPdfError("");
    setPdfDoc(null);
    setPdfPageText("");
    setNumPages(0);
    pageTextsRef.current.clear();

    void (async () => {
      try {
        const pdfjs = await import("pdfjs-dist");
        if (cancelled) return;
        pdfjs.GlobalWorkerOptions.workerSrc = new URL(
          "./documents/pdf.worker.min.mjs",
          import.meta.url,
        ).toString();
        const loadingTask = pdfjs.getDocument({
          // Stream the authenticated file endpoint directly; never buffer a
          // whole PDF or a base64 copy just to display the full viewer.
          url,
          withCredentials: true,
          rangeChunkSize: 64 * 1024,
          disableAutoFetch: true,
          disableStream: false,
        });
        if (cancelled) {
          await loadingTask.destroy().catch(() => {});
          return;
        }
        loadingTaskRef.current = loadingTask;
        const doc = await loadingTask.promise;
        await adoptPdfDocumentIfCurrent(doc, cancelled, (current) => {
          pdfDocRef.current = current;
          setPdfDoc(current);
          setNumPages(current.numPages);
          setPageNum(1);
          setRotation(0);
        });
      } catch (error: unknown) {
        if (!cancelled) {
          console.error("[pdf-viewer] load failed:", error);
          setPdfError(t("تعذّر تحميل ملف PDF"));
        }
      } finally {
        if (!cancelled) setPdfLoading(false);
      }
    })();

    return () => {
      cancelled = true;
      const resources = {
        renderTask: renderTaskRef.current,
        loadingTask: loadingTaskRef.current,
        pdfDoc: pdfDocRef.current,
      };
      renderTaskRef.current = null;
      loadingTaskRef.current = null;
      pdfDocRef.current = null;
      void releasePdfViewerResources(resources);
    };
  }, [id, mime, url]);

  useEffect(() => {
    if (!pdfDoc || !canvasRef.current) return;
    let cancelled = false;
    const canvas = canvasRef.current;
    setPdfPageText("");
    try {
      renderTaskRef.current?.cancel();
    } catch {
      // Previous page was already destroyed.
    }

    void (async () => {
      const page = await pdfDoc.getPage(pageNum);
      try {
        if (cancelled) return;
        const context = canvas.getContext("2d");
        if (!context) return;
        const viewport = page.getViewport({ scale: zoom, rotation });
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
        const task = page.render({ canvasContext: context, viewport });
        renderTaskRef.current = task;
        const textPromise = page.getTextContent();
        const [textContent] = await Promise.all([textPromise, task.promise]);
        if (!cancelled) {
          const text = textContent.items
            .map((item) => ("str" in item ? item.str : ""))
            .join(" ")
            .trim();
          setPdfPageText(text.slice(0, 50_000));
        }
      } catch (error: unknown) {
        if (!cancelled && (error as { name?: string })?.name !== "RenderingCancelledException") {
          console.error("[pdf-viewer] page render error:", error);
        }
      } finally {
        page.cleanup();
        if (!cancelled) renderTaskRef.current = null;
      }
    })().catch(() => {});

    return () => {
      cancelled = true;
      try {
        renderTaskRef.current?.cancel();
      } catch {
        // Document teardown also cancels rendering.
      }
      renderTaskRef.current = null;
      // The render effect owns the live canvas that is mounted at this point,
      // so this cleanup is the safe place to release its backing store.
      resetCanvasBackingStore(canvas);
    };
  }, [pdfDoc, pageNum, zoom, rotation]);

  // Debounced, sequential text search. Late pages from an old query are ignored.
  useEffect(() => {
    if (!pdfDoc) {
      setMatchingPages([]);
      setMatchIdx(0);
      return;
    }
    const query = searchQuery.trim().toLocaleLowerCase();
    if (!query) {
      setMatchingPages([]);
      setMatchIdx(0);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        const hits: number[] = [];
        for (let number = 1; number <= pdfDoc.numPages; number++) {
          if (cancelled) return;
          let text = pageTextsRef.current.get(number);
          if (text === undefined) {
            let page: pdfjsLib.PDFPageProxy | null = null;
            try {
              page = await pdfDoc.getPage(number);
              const content = await page.getTextContent();
              text = content.items
                .map((item) => ("str" in item ? item.str : ""))
                .join(" ")
                .toLocaleLowerCase();
              if (!cancelled) pageTextsRef.current.set(number, text);
            } catch {
              // One damaged page must not hide matches in the remaining pages.
              text = "";
            } finally {
              page?.cleanup();
            }
          }
          if (cancelled) return;
          if (text.includes(query)) hits.push(number);
        }
        if (!cancelled) {
          setMatchingPages(hits);
          setMatchIdx(0);
          if (hits.length > 0) setPageNum(hits[0]);
        }
      })().catch(() => {
        if (!cancelled) {
          setMatchingPages([]);
          setMatchIdx(0);
        }
      });
    }, 300);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [pdfDoc, searchQuery]);

  function gotoPage(n: number) {
    setPageNum(Math.max(1, Math.min(numPages, n)));
  }

  function rotate() {
    setRotation((value) => nextClockwiseRotation(value));
  }

  async function fitToWidth() {
    const stage = containerRef.current;
    const scrollArea = stage?.firstElementChild;
    let horizontalPadding = 0;
    if (scrollArea instanceof HTMLElement) {
      const styles = window.getComputedStyle(scrollArea);
      horizontalPadding = (Number.parseFloat(styles.paddingLeft) || 0)
        + (Number.parseFloat(styles.paddingRight) || 0);
    }
    const availableWidth = Math.max(1, (stage?.clientWidth ?? 700) - horizontalPadding);
    if (!isPdf(mime)) {
      const image = imageRef.current;
      if (!image) return;
      // getBoundingClientRect includes both zoom and the rotated bounding box,
      // so this also works when max-width/max-height constrained the image.
      const renderedWidth = image.getBoundingClientRect().width;
      if (renderedWidth > 0) {
        setZoom(clampViewerZoom(zoomForRenderedWidth(zoom, availableWidth, renderedWidth)));
      }
      return;
    }
    if (!pdfDoc) return;
    try {
      const page = await pdfDoc.getPage(pageNum);
      try {
        if (pdfDocRef.current !== pdfDoc) return;
        const base = page.getViewport({ scale: 1, rotation });
        setZoom(clampViewerZoom(zoomForRenderedWidth(1, availableWidth, base.width)));
      } finally {
        page.cleanup();
      }
    } catch {
      // The document can be replaced or closed while its page is loading.
    }
  }

  function handleNextMatch() {
    if (matchingPages.length === 0) return;
    const next = (matchIdx + 1) % matchingPages.length;
    setMatchIdx(next);
    setPageNum(matchingPages[next]);
  }

  function handlePrint() {
    if (!isPdf(mime)) {
      window.print();
      return;
    }
    const iframe = document.createElement("iframe");
    iframe.setAttribute("aria-hidden", "true");
    iframe.style.position = "fixed";
    iframe.style.width = "0";
    iframe.style.height = "0";
    iframe.style.border = "0";
    iframe.src = url;
    const remove = () => iframe.remove();
    iframe.onload = () => {
      try {
        if (!iframe.contentWindow) throw new Error("Print frame unavailable");
        iframe.contentWindow.focus();
        iframe.contentWindow.print();
      } catch {
        window.print();
      }
      window.setTimeout(remove, 60_000);
    };
    document.body.appendChild(iframe);
  }

  return (
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-50 bg-slate-950/95 backdrop-blur-md" />
      <Dialog.Content
        data-print-viewer="document"
        data-rotation={rotation}
        className="animate-fadein fixed inset-0 z-50 flex flex-col bg-slate-950/95 backdrop-blur-md focus:outline-none"
      >
        <Dialog.Title className="sr-only">{t("معاينة: {x}", { x: title })}</Dialog.Title>
        <Dialog.Description className="sr-only">
          {t("معاينة المستند مع أدوات التنقل والبحث والتكبير والطباعة.")}
        </Dialog.Description>
        <DocViewerToolbar
        title={title}
        mime={mime}
        ext={ext}
        pdfLoading={pdfLoading}
        numPages={numPages}
        pageNum={pageNum}
        zoom={zoom}
        download={download}
        showThumbnails={showThumbnails}
        searchQuery={searchQuery}
        searchMatchCount={matchingPages.length}
        searchMatchIndex={matchIdx}
        onPageChange={gotoPage}
        onZoomChange={setZoom}
        onFitWidth={fitToWidth}
        onRotate={rotate}
        onToggleThumbnails={() => setShowThumbnails((value) => !value)}
        onSearchChange={setSearchQuery}
        onNextSearchMatch={handleNextMatch}
        onPrint={handlePrint}
        onClose={onClose}
      />

      <div data-doc-viewer-body className="flex min-h-0 flex-1 overflow-hidden">
        {isPdf(mime) && pdfDoc && showThumbnails && numPages > 0 && (
          <aside
            aria-label={t("مصغرات الصفحات")}
            className="w-40 shrink-0 space-y-2.5 overflow-y-auto border-e border-white/10 bg-slate-900/70 p-3"
          >
            {Array.from({ length: numPages }, (_, index) => index + 1).map((number) => (
              <PdfThumbnailItem
                key={number}
                pdfDoc={pdfDoc}
                pageNumber={number}
                active={number === pageNum}
                matched={matchingPages.includes(number)}
                onSelect={gotoPage}
              />
            ))}
          </aside>
        )}

        <div
          ref={containerRef}
          data-doc-viewer-content
          className="flex min-w-0 flex-1 flex-col overflow-hidden"
        >
          <DocViewerContent
            mime={mime}
            ext={ext}
            url={url}
            download={download}
            title={title}
            pdfLoading={pdfLoading}
            pdfError={pdfError}
            zoom={zoom}
            rotation={rotation}
            canvasRef={canvasRef}
            imageRef={imageRef}
            pdfPageText={pdfPageText}
            pageNum={pageNum}
            numPages={numPages}
          />
        </div>
      </div>
      </Dialog.Content>
    </Dialog.Portal>
  );
}

export function DocDetailClient({
  id,
  mime,
  ext,
  title,
  isAdmin,
}: {
  id: number;
  mime: string;
  ext?: string | null;
  title: string;
  isAdmin: boolean;
}) {
  const [open, setOpen] = useState(false);

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      {open && <DocViewer id={id} mime={mime} ext={ext} title={title} onClose={() => setOpen(false)} />}
      <div className="flex flex-wrap items-center gap-2.5">
        <Dialog.Trigger asChild>
          <Button><Eye className="h-4 w-4" />{t("عرض المستند")}</Button>
        </Dialog.Trigger>
        <Button asChild variant="outline">
          <a href={`/api/documents/${id}/file?download=1`}><Download className="h-4 w-4" />{t("تنزيل")}</a>
        </Button>
        {isAdmin && <DocumentDeleteDialog id={id} title={title} />}
      </div>
    </Dialog.Root>
  );
}
