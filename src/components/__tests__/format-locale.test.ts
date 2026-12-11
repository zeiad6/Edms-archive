import { describe, expect, it } from "vitest";
import { formatBytes, formatDate, formatDateTime, formatNumber } from "@/lib/format";

describe("locale-aware formatters", () => {
  it("uses localized byte units and digits", () => {
    expect(formatBytes(1536, "en")).toBe("1.5 KB");
    expect(formatBytes(1536, "ar")).toContain("ك.ب");
    expect(formatBytes(1536, "ar")).not.toContain("KB");
  });

  it("formats dates and numbers explicitly for each supported language", () => {
    const value = new Date("2025-04-15T12:30:00Z");
    expect(formatDate(value, "en")).toContain("April");
    expect(formatDate(value, "ar")).not.toContain("April");
    expect(formatDateTime(value, "en")).toMatch(/2025/);
    expect(formatNumber(12345, "en")).toBe("12,345");
    expect(formatNumber(12345, "ar")).not.toBe("12,345");
  });

  it("returns the safe fallback for invalid dates", () => {
    expect(formatDate("not-a-date", "en")).toBe("—");
    expect(formatDateTime("not-a-date", "ar")).toBe("—");
  });
});
