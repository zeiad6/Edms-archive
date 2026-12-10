import { afterEach, describe, expect, it, vi } from "vitest";
import {
  adoptPdfDocumentIfCurrent,
  boundedCanvasMetrics,
  MAX_PDF_CANVAS_DIMENSION,
  MAX_PDF_CANVAS_PIXELS,
} from "@/components/documents/doc-viewer-content";
import { decodeBase64Pdf, fetchPdfDataMetadata } from "@/components/documents/pdf-preview";

afterEach(() => vi.unstubAllGlobals());

describe("PDF viewer reliability helpers", () => {
  it("caps DPR and canvas allocation without changing CSS page geometry", () => {
    expect(boundedCanvasMetrics(100, 50, 4)).toMatchObject({
      pixelWidth: 200,
      pixelHeight: 100,
      cssWidth: 100,
      cssHeight: 50,
      outputScale: 2,
    });
    const bounded = boundedCanvasMetrics(20_000, 10_000, 3);
    expect(bounded.pixelWidth).toBeLessThanOrEqual(MAX_PDF_CANVAS_DIMENSION);
    expect(bounded.pixelHeight).toBeLessThanOrEqual(MAX_PDF_CANVAS_DIMENSION);
    expect(bounded.pixelWidth * bounded.pixelHeight).toBeLessThanOrEqual(MAX_PDF_CANVAS_PIXELS);
    expect(bounded.cssWidth).toBe(20_000);
    expect(bounded.cssHeight).toBe(10_000);
  });

  it("destroys a document that resolves after cancellation", async () => {
    const late = { destroy: vi.fn(async () => {}) };
    const adopt = vi.fn();
    await expect(adoptPdfDocumentIfCurrent(late, true, adopt)).resolves.toBe(false);
    expect(late.destroy).toHaveBeenCalledOnce();
    expect(adopt).not.toHaveBeenCalled();

    const current = { destroy: vi.fn(async () => {}) };
    await expect(adoptPdfDocumentIfCurrent(current, false, adopt)).resolves.toBe(true);
    expect(adopt).toHaveBeenCalledWith(current);
    expect(current.destroy).not.toHaveBeenCalled();
  });

  it("reads size/range metadata with HEAD instead of downloading PDF bytes", async () => {
    const fetchMock = vi.fn(async () => new Response(null, {
      status: 200,
      headers: { "X-PDF-Size": "4096", "Accept-Ranges": "bytes" },
    }));
    vi.stubGlobal("fetch", fetchMock);
    const controller = new AbortController();

    await expect(fetchPdfDataMetadata(42, controller.signal)).resolves.toEqual({
      size: 4096,
      supportsRanges: true,
    });
    expect(fetchMock).toHaveBeenCalledWith("/api/documents/42/pdf-data", {
      method: "HEAD",
      credentials: "same-origin",
      signal: controller.signal,
    });
  });

  it("rejects missing metadata and decodes only the explicit compatibility payload", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 200 })));
    await expect(fetchPdfDataMetadata(7)).rejects.toThrow("Missing PDF size");
    const encoded = Buffer.from("%PDF-1.7").toString("base64");
    expect(new TextDecoder().decode(decodeBase64Pdf(encoded))).toBe("%PDF-1.7");
  });
});
