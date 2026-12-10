"use client";

import { useState, useCallback, useEffect, useRef } from "react";
import { scanBarcodeFromDataUrl, parseDocumentRefFromBarcode } from "@/lib/barcode-scanner";

/** A single scanned page with optional barcode metadata. */
export interface ScannedPage {
  id: string;
  dataUrl: string;
  barcode?: { format: string; text: string } | null;
  barcodePending?: boolean;
  /** Generated sample pages must remain distinguishable from real scans. */
  simulated?: boolean;
}

/** Barcode detection lifecycle state. */
export type BarcodeStatus = "idle" | "scanning" | "found" | "none";

export interface AddScannedPageOptions {
  simulated?: boolean;
}

let _pid = 0;
function nextId() {
  return `page_${++_pid}_${Date.now()}`;
}

/**
 * Adds placeholders synchronously in capture order. Barcode promises only
 * enrich their own placeholder, so out-of-order detection cannot reorder pages.
 */
export function usePageManager(docNumberRef?: React.RefObject<HTMLInputElement | null>) {
  const [pages, setPages] = useState<ScannedPage[]>([]);
  const [barcodeStatus, setBarcodeStatus] = useState<BarcodeStatus>("idle");
  const generationRef = useRef(0);
  const mountedRef = useRef(true);
  const pendingRef = useRef(0);
  const sequenceRef = useRef(0);
  const outcomesRef = useRef(new Map<number, Exclude<BarcodeStatus, "idle" | "scanning">>([]));

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      generationRef.current += 1;
    };
  }, []);

  const addPageWithBarcode = useCallback(
    async (dataUrl: string, fallbackDocNumber?: string, options: AddScannedPageOptions = {}) => {
      const generation = generationRef.current;
      const sequence = ++sequenceRef.current;
      const id = nextId();
      pendingRef.current += 1;
      outcomesRef.current.delete(sequence);
      setBarcodeStatus("scanning");
      setPages((prev) => [
        ...prev,
        {
          id,
          dataUrl,
          barcode: null,
          barcodePending: true,
          simulated: options.simulated === true,
        },
      ]);

      let barcode: { format: string; text: string } | null = null;
      try {
        const result = await scanBarcodeFromDataUrl(dataUrl);
        if (result) barcode = { format: result.format, text: result.text };

        if (!mountedRef.current || generationRef.current !== generation) return;
        const parsed = result ? parseDocumentRefFromBarcode(result.text) : null;
        const docNumber = parsed?.isValid && parsed.docNumber ? parsed.docNumber : fallbackDocNumber;
        if (docNumber && docNumberRef?.current) docNumberRef.current.value = docNumber;
      } catch {
        if (mountedRef.current && generationRef.current === generation && fallbackDocNumber && docNumberRef?.current) {
          docNumberRef.current.value = fallbackDocNumber;
        }
      } finally {
        if (mountedRef.current && generationRef.current === generation) {
          setPages((prev) =>
            prev.map((page) =>
              page.id === id ? { ...page, barcode, barcodePending: false } : page,
            ),
          );
          outcomesRef.current.set(sequence, barcode ? "found" : "none");
          pendingRef.current = Math.max(0, pendingRef.current - 1);
          if (pendingRef.current === 0) {
            const latestSequence = Math.max(...outcomesRef.current.keys());
            setBarcodeStatus(outcomesRef.current.get(latestSequence) ?? "none");
            outcomesRef.current.clear();
          } else {
            setBarcodeStatus("scanning");
          }
        }
      }
    },
    [docNumberRef],
  );

  /** Remove a single page by its stable ID. */
  const removePage = useCallback((id: string) => {
    setPages((prev) => prev.filter((page) => page.id !== id));
  }, []);

  /** Move a page from `fromIdx` to `toIdx`, ignoring stale/out-of-range events. */
  const reorderPage = useCallback((fromIdx: number, toIdx: number) => {
    setPages((prev) => {
      if (fromIdx === toIdx || fromIdx < 0 || fromIdx >= prev.length || toIdx < 0 || toIdx >= prev.length) return prev;
      const next = [...prev];
      const [moved] = next.splice(fromIdx, 1);
      next.splice(toIdx, 0, moved);
      return next;
    });
  }, []);

  /** Reset state and make all outstanding barcode completions obsolete. */
  const clearAll = useCallback(() => {
    generationRef.current += 1;
    pendingRef.current = 0;
    outcomesRef.current.clear();
    setPages([]);
    setBarcodeStatus("idle");
  }, []);

  return {
    pages,
    barcodeStatus,
    addPageWithBarcode,
    removePage,
    reorderPage,
    clearAll,
    setBarcodeStatus,
  } as const;
}
