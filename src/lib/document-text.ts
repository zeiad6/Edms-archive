import { open } from "node:fs/promises";
import { extname } from "node:path";
import { extractPdfText, ocrScannedPdf } from "@/lib/pdf-text";
import { runTesseractOcr } from "@/lib/tesseract";

const MAX_TEXT_BYTES = 2 * 1024 * 1024;
const TEXT_EXTS = new Set([".txt", ".text", ".csv"]);
const RASTER_EXTS = new Set([
  ".jpg",
  ".jpeg",
  ".png",
  ".webp",
  ".tif",
  ".tiff",
  ".bmp",
  ".gif",
  ".svg",
]);

/** A permanent extraction failure; retrying the same bytes cannot fix it. */
export class UnsupportedDocumentFormatError extends Error {
  readonly permanent = true;

  constructor(extension: string) {
    super(`صيغة المستند ${extension || "بدون امتداد"} غير مدعومة لاستخراج النص`);
    this.name = "UnsupportedDocumentFormatError";
  }
}

function decodeText(bytes: Buffer): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return bytes.subarray(2).toString("utf16le");
  }
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return bytes.subarray(3).toString("utf8");
  }
  return bytes.toString("utf8");
}

/** Reads text formats directly, with a hard input cap instead of invoking OCR. */
export async function extractPlainText(filePath: string): Promise<string> {
  const handle = await open(filePath, "r");
  try {
    const { size } = await handle.stat();
    const length = Math.min(size, MAX_TEXT_BYTES);
    const bytes = Buffer.alloc(length);
    if (length > 0) await handle.read(bytes, 0, length, 0);
    return decodeText(bytes).replace(/^\uFEFF/, "").trim();
  } finally {
    await handle.close();
  }
}

/**
 * Extract text according to the actual supported format. PDFs use their text
 * layer first and bounded page rasterization second; only raster images go to
 * Tesseract. Office and unknown formats fail explicitly and permanently.
 */
export async function extractDocumentText(filePath: string): Promise<string> {
  const extension = extname(filePath).toLowerCase();
  if (extension === ".pdf") {
    const pdfText = await extractPdfText(filePath);
    if (pdfText) return pdfText;
    return (await ocrScannedPdf(filePath)).text;
  }
  if (TEXT_EXTS.has(extension)) return extractPlainText(filePath);
  if (RASTER_EXTS.has(extension)) return runTesseractOcr(filePath);
  throw new UnsupportedDocumentFormatError(extension);
}
