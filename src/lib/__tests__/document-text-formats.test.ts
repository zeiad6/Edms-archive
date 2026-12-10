// @vitest-environment node
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const mocks = vi.hoisted(() => ({
  extractPdfText: vi.fn(),
  ocrScannedPdf: vi.fn(),
  runTesseractOcr: vi.fn(),
}));
vi.mock("@/lib/pdf-text", () => ({
  extractPdfText: mocks.extractPdfText,
  ocrScannedPdf: mocks.ocrScannedPdf,
}));
vi.mock("@/lib/tesseract", () => ({ runTesseractOcr: mocks.runTesseractOcr }));

const root = mkdtempSync(path.join(tmpdir(), "edms-document-text-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
beforeEach(() => {
  mocks.extractPdfText.mockReset();
  mocks.ocrScannedPdf.mockReset();
  mocks.runTesseractOcr.mockReset();
});

describe("document text format dispatch", () => {
  it("reads Arabic/English TXT directly without invoking Tesseract", async () => {
    const { extractDocumentText } = await import("@/lib/document-text");
    const filePath = path.join(root, "bilingual.txt");
    writeFileSync(filePath, "\uFEFFسجل الأرشفة\nEnglish plain text", "utf8");

    await expect(extractDocumentText(filePath)).resolves.toBe("سجل الأرشفة\nEnglish plain text");
    expect(mocks.runTesseractOcr).not.toHaveBeenCalled();
  });

  it("uses bounded scanned-PDF OCR only when the text layer is absent", async () => {
    const { extractDocumentText } = await import("@/lib/document-text");
    const filePath = path.join(root, "scan.pdf");
    writeFileSync(filePath, "%PDF-1.4\n%%EOF");
    mocks.extractPdfText.mockResolvedValue(null);
    mocks.ocrScannedPdf.mockResolvedValue({ text: "نص ممسوح scanned text" });

    await expect(extractDocumentText(filePath)).resolves.toBe("نص ممسوح scanned text");
    expect(mocks.ocrScannedPdf).toHaveBeenCalledWith(filePath);
    expect(mocks.runTesseractOcr).not.toHaveBeenCalled();
  });

  it("marks unsupported Office input explicitly instead of blindly invoking OCR", async () => {
    const { extractDocumentText, UnsupportedDocumentFormatError } = await import("@/lib/document-text");
    const filePath = path.join(root, "legacy.docx");
    writeFileSync(filePath, "not an image");

    await expect(extractDocumentText(filePath)).rejects.toBeInstanceOf(UnsupportedDocumentFormatError);
    expect(mocks.runTesseractOcr).not.toHaveBeenCalled();
    expect(mocks.extractPdfText).not.toHaveBeenCalled();
  });
});
