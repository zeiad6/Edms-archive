// @vitest-environment node
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildPdfFromJpegs } from "@/lib/scan-pdf";

const mocks = vi.hoisted(() => ({
  getDocument: vi.fn(),
  runTesseractOcr: vi.fn(),
}));

vi.mock("pdfjs-dist/legacy/build/pdf.mjs", () => ({ getDocument: mocks.getDocument }));
vi.mock("@/lib/tesseract", () => ({ runTesseractOcr: mocks.runTesseractOcr }));

const root = mkdtempSync(path.join(tmpdir(), "edms-pdf-raster-test-"));

afterAll(() => rmSync(root, { recursive: true, force: true }));
beforeEach(() => {
  mocks.getDocument.mockReset();
  mocks.runTesseractOcr.mockReset();
});

interface MockPage {
  getViewport: (options: { scale: number }) => { width: number; height: number };
  getTextContent: () => Promise<{ items: Array<{ str: string }> }>;
  render: (options: unknown) => { promise: Promise<void> };
  cleanup: ReturnType<typeof vi.fn>;
}

function page(text = "", renderError?: Error): MockPage {
  return {
    getViewport: ({ scale }) => ({ width: 600 * scale, height: 800 * scale }),
    getTextContent: async () => ({ items: text ? [{ str: text }] : [] }),
    render: () => ({ promise: renderError ? Promise.reject(renderError) : Promise.resolve() }),
    cleanup: vi.fn(),
  };
}

function installDocument(pages: MockPage[], numPages = pages.length) {
  const doc = {
    numPages,
    getPage: vi.fn(async (number: number) => {
      const found = pages[number - 1];
      if (!found) throw new Error(`Unexpected page ${number}`);
      return found;
    }),
    destroy: vi.fn(async () => {}),
  };
  const loadingTask = { promise: Promise.resolve(doc), destroy: vi.fn(async () => {}) };
  mocks.getDocument.mockReturnValue(loadingTask);
  return { doc, loadingTask };
}

function canvasFactory() {
  const canvases: Array<{ width: number; height: number }> = [];
  const createCanvas = (width: number, height: number) => {
    const context = { canvas: null as unknown };
    const canvas = {
      width,
      height,
      getContext: () => context,
      toBuffer: () => Buffer.from("mock-png"),
    };
    context.canvas = canvas;
    canvases.push(canvas);
    return canvas;
  };
  return { createCanvas, canvases };
}

/** Structurally valid image-only PDF containing JPEG XObjects and no text ops. */
function scannedFixture(pageCount = 3): string {
  const pages = Array.from({ length: pageCount }, () => {
    const bytes = new Uint8Array([
      0xff, 0xd8,
      0xff, 0xc0, 0x00, 0x11, 0x08,
      0x03, 0x20, 0x04, 0xb0, 0x03,
      0x01, 0x11, 0x00, 0x02, 0x11, 0x00, 0x03, 0x11, 0x00,
      0xff, 0xd9,
    ]);
    return { bytes, width: 1200, height: 800, gray: false };
  });
  const filePath = path.join(root, "arabic-english-image-only.pdf");
  writeFileSync(filePath, buildPdfFromJpegs(pages));
  return filePath;
}

describe("PDF text extraction and bounded rasterization", () => {
  it("uses an Arabic/English text layer without invoking OCR", async () => {
    const { extractPdfText } = await import("@/lib/pdf-text");
    const textPage = page("تقرير الأرشفة الإلكترونية — English annual records report 2026");
    const { doc } = installDocument([textPage]);
    const filePath = scannedFixture(1);

    await expect(extractPdfText(filePath)).resolves.toContain("English annual records");
    expect(mocks.runTesseractOcr).not.toHaveBeenCalled();
    expect(textPage.cleanup).toHaveBeenCalledOnce();
    expect(doc.destroy).toHaveBeenCalledOnce();
  });

  it("rasterizes only the page bound, OCRs realistic Arabic/English text, and cleans up", async () => {
    const { ocrScannedPdf } = await import("@/lib/pdf-text");
    const pages = [page(), page(), page()];
    const { doc } = installDocument(pages);
    const { createCanvas, canvases } = canvasFactory();
    const imagePaths: string[] = [];
    const ocrPage = vi.fn(async (imagePath: string) => {
      imagePaths.push(imagePath);
      expect(existsSync(imagePath)).toBe(true);
      return imagePath.includes("page-1")
        ? "محضر اجتماع لجنة التحول الرقمي واعتماد الأرشفة الإلكترونية"
        : "Approved procurement contract EDMS-2026-0042";
    });

    const result = await ocrScannedPdf(scannedFixture(), {
      maxPages: 2,
      createCanvas,
      ocrPage,
    });

    expect(result).toMatchObject({ pagesProcessed: 2, totalPages: 3, truncated: true });
    expect(result.text).toContain("التحول الرقمي");
    expect(result.text).toContain("EDMS-2026-0042");
    expect(doc.getPage).toHaveBeenCalledTimes(2);
    expect(doc.getPage).not.toHaveBeenCalledWith(3);
    expect(ocrPage).toHaveBeenCalledTimes(2);
    expect(pages.every((item) => item.cleanup.mock.calls.length === 1)).toBe(true);
    expect(doc.destroy).toHaveBeenCalledOnce();
    expect(imagePaths.every((imagePath) => !existsSync(imagePath))).toBe(true);
    expect(canvases.every((canvas) => canvas.width === 0 && canvas.height === 0)).toBe(true);
  });

  it("destroys the PDF and removes the current image after a render failure", async () => {
    const { ocrScannedPdf } = await import("@/lib/pdf-text");
    const failedPage = page("", new Error("renderer failed"));
    const { doc } = installDocument([failedPage]);
    const { createCanvas } = canvasFactory();

    await expect(ocrScannedPdf(scannedFixture(1), {
      createCanvas,
      ocrPage: vi.fn(async () => "must not run"),
    })).rejects.toThrow("renderer failed");
    expect(failedPage.cleanup).toHaveBeenCalledOnce();
    expect(doc.destroy).toHaveBeenCalledOnce();
  });

  it("caps raster dimensions and total pixels", async () => {
    const { boundedPdfRasterScale, PDF_OCR_MAX_CANVAS_DIMENSION, PDF_OCR_MAX_CANVAS_PIXELS } =
      await import("@/lib/pdf-text");
    const scale = boundedPdfRasterScale(10_000, 8_000, 3);
    expect(10_000 * scale).toBeLessThanOrEqual(PDF_OCR_MAX_CANVAS_DIMENSION);
    expect(8_000 * scale).toBeLessThanOrEqual(PDF_OCR_MAX_CANVAS_DIMENSION);
    expect(10_000 * scale * 8_000 * scale).toBeLessThanOrEqual(PDF_OCR_MAX_CANVAS_PIXELS + 1);
    expect(() => boundedPdfRasterScale(0, 800)).toThrow();
  });
});
