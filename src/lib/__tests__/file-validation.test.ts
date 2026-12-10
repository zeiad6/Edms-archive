// @vitest-environment node
import { describe, expect, it } from "vitest";
import { sanitizeSvgBytes, validateAndSanitizeDocumentBytes, validateMagicBytes } from "@/lib/file-validation";

describe("document signature and SVG sanitization", () => {
  it("removes executable SVG content without deleting the safe document structure", async () => {
    const hostile = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)">
      <script>alert(2)</script>
      <foreignObject><iframe src="https://invalid.example"></iframe></foreignObject>
      <a xlink:href="javascript:alert(3)"><text x="10" y="20">Contract</text></a>
    </svg>`);
    const result = (await sanitizeSvgBytes(hostile)).toString("utf8");
    expect(result).toContain("<svg");
    expect(result).toContain("Contract");
    expect(result).not.toMatch(/<script|onload|foreignObject|iframe|javascript:/i);
    expect(validateMagicBytes(Buffer.from(result), "svg")).toBe(true);
  });

  it("rejects fake PDFs and unsafe sanitized SVG remnants", async () => {
    await expect(validateAndSanitizeDocumentBytes(Buffer.from("not a pdf"), "pdf")).rejects.toThrow();
    await expect(validateAndSanitizeDocumentBytes(Buffer.from("plain text"), "svg")).rejects.toThrow();
  });

  it("accepts ordinary PDF and text signatures", async () => {
    await expect(validateAndSanitizeDocumentBytes(Buffer.from("%PDF-1.4\n"), "pdf")).resolves.toEqual(Buffer.from("%PDF-1.4\n"));
    await expect(validateAndSanitizeDocumentBytes(Buffer.from("Arabic/English text"), "txt")).resolves.toEqual(Buffer.from("Arabic/English text"));
  });
});
