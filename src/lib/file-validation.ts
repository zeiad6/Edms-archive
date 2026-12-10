import DOMPurify from "dompurify";
import { extFromName, mimeFromExt } from "@/lib/format";

export const MAX_DOCUMENT_FILE_SIZE = 50 * 1024 * 1024; // 50 MB

export const ALLOWED_DOCUMENT_EXTENSIONS = new Set([
  "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "txt", "csv", "rtf",
  "jpg", "jpeg", "png", "gif", "bmp", "tiff", "tif", "svg", "webp",
]);

/**
 * Verify file magic bytes against the normalized extension. Both initial and
 * replacement uploads must call this before any bytes reach storage.
 */
export function validateMagicBytes(bytes: Buffer, ext: string): boolean {
  if (bytes.length === 0) return false;
  switch (ext.toLowerCase()) {
    case "pdf":
      return bytes.length >= 5 && bytes.subarray(0, 5).toString("latin1") === "%PDF-";
    case "png":
      return (
        bytes.length >= 8 &&
        bytes[0] === 0x89 &&
        bytes[1] === 0x50 &&
        bytes[2] === 0x4e &&
        bytes[3] === 0x47 &&
        bytes[4] === 0x0d &&
        bytes[5] === 0x0a &&
        bytes[6] === 0x1a &&
        bytes[7] === 0x0a
      );
    case "jpg":
    case "jpeg":
      return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    case "gif": {
      if (bytes.length < 6) return false;
      const sig = bytes.subarray(0, 6).toString("latin1");
      return sig === "GIF87a" || sig === "GIF89a";
    }
    case "webp":
      return (
        bytes.length >= 12 &&
        bytes.subarray(0, 4).toString("latin1") === "RIFF" &&
        bytes.subarray(8, 12).toString("latin1") === "WEBP"
      );
    case "bmp":
      return bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d;
    case "tiff":
    case "tif":
      return (
        bytes.length >= 4 &&
        ((bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0x00) ||
          (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a))
      );
    case "docx":
    case "xlsx":
    case "pptx":
      return (
        bytes.length >= 4 &&
        bytes[0] === 0x50 &&
        bytes[1] === 0x4b &&
        (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07)
      );
    case "doc":
    case "xls":
    case "ppt":
      return (
        bytes.length >= 4 &&
        ((bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) ||
          (bytes[0] === 0x50 && bytes[1] === 0x4b))
      );
    case "rtf":
      return bytes.length >= 5 && bytes.subarray(0, 5).toString("latin1") === "{\\rtf";
    case "svg": {
      const head = bytes.subarray(0, 4096).toString("utf8").trimStart();
      return (
        (head.startsWith("<svg") || head.startsWith("<?xml") || head.startsWith("<!DOCTYPE svg")) &&
        /<svg[\s>]/i.test(head)
      );
    }
    case "txt":
    case "csv": {
      const sample = bytes.subarray(0, Math.min(bytes.length, 512));
      for (let i = 0; i < sample.length; i++) {
        if (sample[i] === 0x00) return false;
      }
      return true;
    }
    default:
      return false;
  }
}

/** Sanitize SVG markup before it is persisted or served from application storage. */
export async function sanitizeSvgBytes(bytes: Buffer): Promise<Buffer> {
  let raw = bytes.toString("utf8");
  try {
    if (typeof DOMPurify.sanitize === "function") {
      raw = DOMPurify.sanitize(raw, {
        USE_PROFILES: { svg: true, svgFilters: true },
        FORBID_TAGS: ["script", "foreignObject", "iframe", "object", "embed"],
      });
    }
  } catch {
    // The defense-in-depth stripping below still applies if the DOM backend is unavailable.
  }
  raw = raw
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<script[^>]*\/?>/gi, "")
    .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, "")
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/(?:href|xlink:href)\s*=\s*(?:"\s*javascript:[^"]*"|'\s*javascript:[^']*')/gi, "");
  return Buffer.from(raw, "utf8");
}

/** Apply the same signature and SVG policy to initial and version uploads. */
export async function validateAndSanitizeDocumentBytes(bytes: Buffer, ext: string): Promise<Buffer> {
  if (!validateMagicBytes(bytes, ext)) {
    throw new Error("محتوى الملف لا يتطابق مع امتداده أو الملف تالف");
  }
  if (ext.toLowerCase() !== "svg") return bytes;

  const sanitized = await sanitizeSvgBytes(bytes);
  if (!validateMagicBytes(sanitized, "svg")) {
    throw new Error("ملف SVG غير صالح بعد التعقيم");
  }
  return sanitized;
}

export function documentMimeFromExt(ext: string | null): string {
  return ext ? mimeFromExt(ext.toLowerCase()) : "application/octet-stream";
}

/**
 * document_versions currently has no MIME/extension/page-count columns. Infer
 * legacy version metadata conservatively from its original filename, then its
 * generated storage key; unknown extensions stay octet-stream and are always
 * downloaded rather than rendered. Per-version metadata remains a schema need.
 */
export function inferVersionFileMetadata(originalName: string, storageKey: string): {
  ext: string | null;
  mime: string;
} {
  const candidates = [extFromName(originalName), extFromName(storageKey)];
  const ext = candidates.find((candidate) => ALLOWED_DOCUMENT_EXTENSIONS.has(candidate)) ?? null;
  return { ext, mime: documentMimeFromExt(ext) };
}

/** PDF page objects are normally visible even when page content streams are compressed. */
export function detectDocumentPageCount(bytes: Buffer, ext: string | null): number {
  if (ext?.toLowerCase() !== "pdf") return 1;
  const matches = bytes.toString("latin1").match(/\/Type\s*\/Page(?!s)\b/g);
  return Math.max(1, matches?.length ?? 0);
}
