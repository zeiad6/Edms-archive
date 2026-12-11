import { describe, expect, it } from "vitest";
import { containRect, normalizeCanvasPoint } from "@/components/signature/signature-canvas";

describe("signature canvas geometry", () => {
  it("normalizes pointer coordinates in CSS space and clamps captured pointers", () => {
    const rect = { left: 100, top: 50, width: 400, height: 200 };
    expect(normalizeCanvasPoint(300, 150, rect)).toEqual({ x: 0.5, y: 0.5 });
    expect(normalizeCanvasPoint(50, 300, rect)).toEqual({ x: 0, y: 1 });
    expect(normalizeCanvasPoint(100, 50, { ...rect, width: 0 })).toBeNull();
  });

  it("contains an uploaded image without distortion and centres it", () => {
    expect(containRect(400, 200, 200, 200)).toEqual({ x: 0, y: 50, width: 200, height: 100 });
    expect(containRect(200, 400, 200, 200)).toEqual({ x: 50, y: 0, width: 100, height: 200 });
    expect(containRect(0, 400, 200, 200)).toEqual({ x: 0, y: 0, width: 0, height: 0 });
  });
});
