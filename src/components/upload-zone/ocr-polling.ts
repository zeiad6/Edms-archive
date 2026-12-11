export const OCR_POLL_MAX_ATTEMPTS = 10;
export const OCR_POLL_INTERVAL_MS = 1_500;

export type OcrPollResult =
  | { state: "ready"; snippet: string; confirmedOcr: boolean }
  | { state: "empty" };

interface PollOptions {
  signal: AbortSignal;
  fetcher?: typeof fetch;
  maxAttempts?: number;
  intervalMs?: number;
}

function throwIfAborted(signal: AbortSignal) {
  if (signal.aborted) {
    const error = new Error("OCR polling cancelled");
    error.name = "AbortError";
    throw error;
  }
}

function waitForPoll(intervalMs: number, signal: AbortSignal): Promise<void> {
  throwIfAborted(signal);
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      window.clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      const error = new Error("OCR polling cancelled");
      error.name = "AbortError";
      reject(error);
    };
    const timer = window.setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, intervalMs);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Poll the uploaded document rather than assuming OCR finished after one
 * timeout. Explicit -1/0/1/2 values are honored when the API supplies them;
 * an unversioned summary with text is reported as unconfirmed document text.
 */
export async function pollDocumentOcr(documentId: string, options: PollOptions): Promise<OcrPollResult> {
  const fetcher = options.fetcher ?? fetch;
  const maxAttempts = Math.max(1, options.maxAttempts ?? OCR_POLL_MAX_ATTEMPTS);
  const intervalMs = Math.max(0, options.intervalMs ?? OCR_POLL_INTERVAL_MS);

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    throwIfAborted(options.signal);
    const response = await fetcher(`/api/documents/${encodeURIComponent(documentId)}/summary`, {
      signal: options.signal,
      cache: "no-store",
      headers: { Accept: "application/json" },
    });
    const data: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const message = (data as { error?: unknown } | null)?.error;
      throw new Error(typeof message === "string" ? message : `تعذر قراءة حالة OCR (${response.status})`);
    }

    const document = (data as { document?: unknown } | null)?.document;
    if (!document || typeof document !== "object") throw new Error("استجابة حالة OCR غير صالحة");
    const record = document as { ocrProcessed?: unknown; ocrSnippet?: unknown };
    const status = typeof record.ocrProcessed === "number" ? record.ocrProcessed : undefined;
    const snippet = typeof record.ocrSnippet === "string" ? record.ocrSnippet.trim() : "";

    if (status === -1) throw new Error("فشل استخراج النص. يمكنك إعادة المحاولة.");
    if (status === 1) return { state: "ready", snippet, confirmedOcr: true };
    if (status === 2) return { state: "empty" };
    if (status === undefined && snippet) {
      return { state: "ready", snippet, confirmedOcr: false };
    }

    if (attempt < maxAttempts) await waitForPoll(intervalMs, options.signal);
  }

  const error = new Error("لم تكتمل معالجة OCR خلال المهلة. أعد المحاولة دون رفع الملف مجدداً.");
  error.name = "OcrPollTimeoutError";
  throw error;
}

export function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}
