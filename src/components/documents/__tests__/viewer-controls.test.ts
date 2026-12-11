import { describe, expect, it } from "vitest";
import {
  clampViewerZoom,
  nextClockwiseRotation,
  normalizeQuarterTurn,
  zoomForRenderedWidth,
} from "@/components/documents/doc-viewer-toolbar";

describe("document viewer controls", () => {
  it("bounds zoom and rejects non-finite values", () => {
    expect(clampViewerZoom(0.01)).toBe(0.4);
    expect(clampViewerZoom(10)).toBe(3);
    expect(clampViewerZoom(Number.NaN)).toBe(1);
  });

  it("normalizes quarter turns and rotates clockwise", () => {
    expect(normalizeQuarterTurn(-90)).toBe(270);
    expect(normalizeQuarterTurn(450)).toBe(90);
    expect(nextClockwiseRotation(270)).toBe(0);
  });

  it("calculates fit-to-width from the transformed visual width", () => {
    expect(zoomForRenderedWidth(1.5, 600, 300)).toBe(3);
    expect(zoomForRenderedWidth(1, 0, 300)).toBe(1);
  });
});
