// @vitest-environment node
/**
 * REAL-ENGINE Windows coverage. This suite is intentionally explicit opt-in:
 * EDMS_RUN_REAL_WINDOWS_OCR=true. When enabled on the wrong OS or without the
 * bundled Arabic+English Tesseract data it FAILS; it never silently skips a
 * failed engine. The mocked rasterization suite always covers critical logic.
 */
import { afterAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildPdfFromJpegs } from "@/lib/scan-pdf";
import { extractDocumentText } from "@/lib/document-text";

const root = mkdtempSync(path.join(tmpdir(), "edms-real-windows-ocr-"));
const enabled = process.env.EDMS_RUN_REAL_WINDOWS_OCR === "true";

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("REAL ENGINE — Windows Tesseract + pdf.js + @napi-rs/canvas", () => {
  it.runIf(enabled)("OCRs an actual Arabic/English image-only PDF", async () => {
    expect(process.platform, "This explicit real-engine suite must run on Windows").toBe("win32");
    const { createCanvas } = await import("@napi-rs/canvas");
    const canvas = createCanvas(1400, 900);
    const context = canvas.getContext("2d");
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = "#000000";
    context.font = "bold 46px Arial";
    context.fillText("نظام الأرشفة الإلكترونية", 70, 140);
    context.fillText("محضر اعتماد مشروع التحول الرقمي", 70, 230);
    context.fillText("EDMS English scanned document 2026", 70, 340);
    context.fillText("Approval reference EDMS-2026-0042", 70, 430);
    const jpeg = canvas.toBuffer("image/jpeg");
    const pdf = buildPdfFromJpegs([{
      bytes: new Uint8Array(jpeg),
      width: canvas.width,
      height: canvas.height,
      gray: false,
    }]);
    const filePath = path.join(root, "real-arabic-english-scan.pdf");
    writeFileSync(filePath, pdf);

    const text = await extractDocumentText(filePath);
    expect(text).toContain("EDMS");
    expect(text).toMatch(/[\p{Script=Arabic}]/u);
    expect(text.length).toBeGreaterThan(30);
    canvas.width = 0;
    canvas.height = 0;
  }, 180_000);
});
