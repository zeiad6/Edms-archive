import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { usePageManager } from "@/hooks/use-page-manager";
import { waitForVideoMetadata } from "@/hooks/use-camera";

const scan = vi.hoisted(() => vi.fn());
vi.mock("@/lib/barcode-scanner", () => ({
  scanBarcodeFromDataUrl: scan,
  parseDocumentRefFromBarcode: vi.fn(() => ({ isValid: false, docNumber: null })),
}));

afterEach(() => vi.clearAllMocks());

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

describe("camera and page lifecycle", () => {
  it("keeps scanned pages in capture order when barcode results resolve out of order", async () => {
    const first = deferred<{ format: string; text: string } | null>();
    const second = deferred<{ format: string; text: string } | null>();
    scan.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { result } = renderHook(() => usePageManager());

    await act(async () => {
      void result.current.addPageWithBarcode("data:image/png;base64,first");
      void result.current.addPageWithBarcode("data:image/png;base64,second");
    });
    expect(result.current.pages.map((page) => page.dataUrl)).toEqual([
      "data:image/png;base64,first",
      "data:image/png;base64,second",
    ]);

    await act(async () => {
      second.resolve({ format: "QR_CODE", text: "SECOND" });
      await Promise.resolve();
      first.resolve({ format: "QR_CODE", text: "FIRST" });
      await Promise.resolve();
    });
    expect(result.current.pages.map((page) => page.dataUrl)).toEqual([
      "data:image/png;base64,first",
      "data:image/png;base64,second",
    ]);
    expect(result.current.pages.every((page) => page.barcodePending === false)).toBe(true);
  });

  it("waits for real video dimensions and aborts stale metadata waits", async () => {
    const controller = new AbortController();
    const listeners = new Map<string, () => void>();
    const video = {
      readyState: 0,
      videoWidth: 0,
      videoHeight: 0,
      addEventListener(type: string, listener: () => void) { listeners.set(type, listener); },
      removeEventListener(type: string) { listeners.delete(type); },
    } as unknown as HTMLVideoElement;
    const waiting = waitForVideoMetadata(video, controller.signal);
    Object.assign(video, { readyState: 1, videoWidth: 640, videoHeight: 480 });
    await act(async () => {
      listeners.get("loadedmetadata")?.();
      await waiting;
    });

    const aborted = waitForVideoMetadata(video, controller.signal);
    controller.abort();
    await expect(aborted).rejects.toMatchObject({ name: "AbortError" });
  });
});
