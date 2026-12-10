import { mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { runTesseractOcr } from "@/lib/tesseract";

const STANDARD_FONT_URL =
  path.join(process.cwd(), "node_modules/pdfjs-dist/standard_fonts/") + path.sep;

export const PDF_OCR_MAX_PAGES = 20;
export const PDF_OCR_MAX_CANVAS_DIMENSION = 2400;
export const PDF_OCR_MAX_CANVAS_PIXELS = 8_000_000;

interface RasterCanvas {
  width: number;
  height: number;
  getContext(type: "2d"): unknown;
  toBuffer(mime: "image/png"): Buffer;
}

interface CanvasAndContext {
  canvas: RasterCanvas;
  context: unknown;
}

type CreateRasterCanvas = (width: number, height: number) => RasterCanvas;

/** Explicit canvas factory keeps pdf.js independent of a browser DOM in Node. */
export class PdfRasterCanvasFactory {
  constructor(private readonly createCanvas: CreateRasterCanvas) {}

  create(width: number, height: number): CanvasAndContext {
    if (width <= 0 || height <= 0) throw new Error("أبعاد صفحة PDF غير صالحة");
    const canvas = this.createCanvas(width, height);
    return { canvas, context: canvas.getContext("2d") };
  }

  reset(pair: CanvasAndContext, width: number, height: number): void {
    if (!pair?.canvas || width <= 0 || height <= 0) throw new Error("أبعاد صفحة PDF غير صالحة");
    pair.canvas.width = width;
    pair.canvas.height = height;
    pair.context = pair.canvas.getContext("2d");
  }

  destroy(pair: CanvasAndContext): void {
    if (!pair?.canvas) return;
    pair.canvas.width = 0;
    pair.canvas.height = 0;
    pair.context = null;
  }
}

/** Bound both DPR-like scale and total allocation for a scanned PDF page. */
export function boundedPdfRasterScale(
  width: number,
  height: number,
  requestedScale = 2,
): number {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new Error("أبعاد صفحة PDF غير صالحة");
  }
  const dimensionScale = Math.min(
    PDF_OCR_MAX_CANVAS_DIMENSION / width,
    PDF_OCR_MAX_CANVAS_DIMENSION / height,
  );
  const pixelScale = Math.sqrt(PDF_OCR_MAX_CANVAS_PIXELS / (width * height));
  const requested = Number.isFinite(requestedScale) && requestedScale > 0 ? requestedScale : 2;
  return Math.min(requested, dimensionScale, pixelScale);
}

async function loadPdf(data: Uint8Array, canvasFactory?: PdfRasterCanvasFactory) {
  const loadingTask = getDocument({
    data,
    useWorkerFetch: false,
    isEvalSupported: false,
    disableFontFace: true,
    standardFontDataUrl: STANDARD_FONT_URL,
    ...(canvasFactory ? { canvasFactory: canvasFactory as never } : {}),
  });
  try {
    return await loadingTask.promise;
  } catch (error) {
    await loadingTask.destroy().catch(() => {});
    throw error;
  }
}

/** Extract a born-digital PDF text layer; null means that OCR is required. */
export async function extractPdfText(filePath: string): Promise<string | null> {
  const data = new Uint8Array(await readFile(filePath));
  const doc = await loadPdf(data);
  try {
    const pages: string[] = [];
    for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber++) {
      const page = await doc.getPage(pageNumber);
      try {
        const content = await page.getTextContent();
        pages.push(
          content.items
            .map((item) => ("str" in item ? String(item.str) : ""))
            .join(" "),
        );
      } finally {
        page.cleanup();
      }
    }
    const text = pages.join("\n").trim();
    return text.length >= 20 ? text : null;
  } finally {
    await doc.destroy();
  }
}

export interface ScannedPdfOcrResult {
  text: string;
  pagesProcessed: number;
  totalPages: number;
  truncated: boolean;
}

export interface ScannedPdfOcrOptions {
  maxPages?: number;
  ocrPage?: (imagePath: string) => Promise<string>;
  /** Test seam; production dynamically loads @napi-rs/canvas only for scans. */
  createCanvas?: CreateRasterCanvas;
}

/** Rasterize a bounded number of image-only PDF pages and OCR each as PNG. */
export async function ocrScannedPdf(
  filePath: string,
  options: ScannedPdfOcrOptions = {},
): Promise<ScannedPdfOcrResult> {
  const createCanvas = options.createCanvas ??
    (await import("@napi-rs/canvas")).createCanvas;
  const canvasFactory = new PdfRasterCanvasFactory(createCanvas);
  const data = new Uint8Array(await readFile(filePath));
  const doc = await loadPdf(data, canvasFactory);
  let tempDir: string;
  try {
    tempDir = await mkdtemp(path.join(tmpdir(), "edms-pdf-ocr-"));
  } catch (error) {
    await doc.destroy().catch(() => {});
    throw error;
  }
  const totalPages = doc.numPages;
  const ocrPage = options.ocrPage ??
    ((imagePath: string) => runTesseractOcr(imagePath, { preprocess: false }));
  const requestedMaxPages = options.maxPages ?? PDF_OCR_MAX_PAGES;
  const maxPages = Number.isFinite(requestedMaxPages)
    ? Math.max(1, Math.min(50, Math.floor(requestedMaxPages)))
    : PDF_OCR_MAX_PAGES;
  const pageLimit = Math.min(totalPages, maxPages);
  const text: string[] = [];
  let pagesProcessed = 0;

  try {
    for (let pageNumber = 1; pageNumber <= pageLimit; pageNumber++) {
      const page = await doc.getPage(pageNumber);
      let pair: CanvasAndContext | null = null;
      const imagePath = path.join(tempDir, `page-${pageNumber}.png`);
      try {
        const base = page.getViewport({ scale: 1 });
        const scale = boundedPdfRasterScale(base.width, base.height);
        const viewport = page.getViewport({ scale });
        pair = canvasFactory.create(
          Math.max(1, Math.ceil(viewport.width)),
          Math.max(1, Math.ceil(viewport.height)),
        );
        await page.render({
          canvasContext: pair.context as never,
          viewport,
        }).promise;
        await writeFile(imagePath, pair.canvas.toBuffer("image/png"));
        const pageText = (await ocrPage(imagePath)).trim();
        if (pageText) text.push(pageText);
        pagesProcessed++;
      } finally {
        if (pair) canvasFactory.destroy(pair);
        page.cleanup();
        await unlink(imagePath).catch(() => {});
      }
    }
  } finally {
    await doc.destroy().catch(() => {});
    await rm(tempDir, { recursive: true, force: true });
  }

  return {
    text: text.join("\n\n").trim(),
    pagesProcessed,
    totalPages,
    truncated: totalPages > pageLimit,
  };
}
