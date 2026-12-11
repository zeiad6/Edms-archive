// @vitest-environment node
import { describe, expect, it } from "vitest";
import { parsePdfRange } from "./route";

describe("pdf-data single-range parsing", () => {
  it("parses bounded and suffix ranges", () => {
    expect(parsePdfRange("bytes=0-65535", 100_000)).toEqual({ start: 0, end: 65_535 });
    expect(parsePdfRange("bytes=90000-", 100_000)).toEqual({ start: 90_000, end: 99_999 });
    expect(parsePdfRange("bytes=-500", 100_000)).toEqual({ start: 99_500, end: 99_999 });
  });

  it("rejects unsatisfiable, multi-range and malformed requests", () => {
    expect(parsePdfRange("bytes=100000-", 100_000)).toBeNull();
    expect(parsePdfRange("bytes=0-10,20-30", 100_000)).toBeNull();
    expect(parsePdfRange("bytes=-0", 100_000)).toBeNull();
    expect(parsePdfRange("not-a-range", 100_000)).toBeNull();
  });
});
