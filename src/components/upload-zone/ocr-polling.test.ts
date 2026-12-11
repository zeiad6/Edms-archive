import { describe, expect, it, vi } from "vitest";
import { isAbortError, pollDocumentOcr } from "@/components/upload-zone/ocr-polling";

function response(document: unknown, ok = true) {
  return new Response(JSON.stringify({ document }), { status: ok ? 200 : 500 });
}

describe("bounded OCR polling", () => {
  it("returns OCR text only after the durable processed state is ready", async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(response({ ocrProcessed: 0 }))
      .mockResolvedValueOnce(response({ ocrProcessed: 1, ocrSnippet: "Arabic contract text" }));
    const result = await pollDocumentOcr("42", { signal: new AbortController().signal, fetcher, intervalMs: 0 });
    expect(result).toEqual({ state: "ready", snippet: "Arabic contract text", confirmedOcr: true });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("distinguishes processed-without-text and terminal failure", async () => {
    await expect(pollDocumentOcr("7", { signal: new AbortController().signal, fetcher: vi.fn(async () => response({ ocrProcessed: 2 })), intervalMs: 0 })).resolves.toEqual({ state: "empty" });
    await expect(pollDocumentOcr("7", { signal: new AbortController().signal, fetcher: vi.fn(async () => response({ ocrProcessed: -1 })), intervalMs: 0 })).rejects.toThrow("فشل استخراج النص");
  });

  it("fails bounded attempts instead of polling forever", async () => {
    const fetcher = vi.fn(async () => response({ ocrProcessed: 0 }));
    await expect(pollDocumentOcr("9", { signal: new AbortController().signal, fetcher, maxAttempts: 2, intervalMs: 0 })).rejects.toMatchObject({ name: "OcrPollTimeoutError" });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("identifies cancellation without treating it as an OCR failure", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(pollDocumentOcr("5", { signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
    expect(isAbortError(new DOMException("cancelled", "AbortError"))).toBe(true);
  });
});
