import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { getHighlightSegments, Highlight, tokenizeSearchQuery } from "../highlight";

describe("advanced-search highlighting", () => {
  it("treats AND and OR as operators only when they are complete tokens", () => {
    expect(tokenizeSearchQuery("RECORD AND report OR ANDROID")).toEqual([
      { term: "RECORD", negated: false },
      { term: "report", negated: false },
      { term: "ANDROID", negated: false },
    ]);
  });

  it("keeps hyphenated words and identifies negated terms", () => {
    expect(tokenizeSearchQuery("rock-and-roll -draft")).toEqual([
      { term: "rock-and-roll", negated: false },
      { term: "draft", negated: true },
    ]);
  });

  it("highlights repeated matches without retaining global regex state", () => {
    expect(getHighlightSegments("record RECORD record", "record")).toEqual([
      { text: "record", match: true },
      { text: " ", match: false },
      { text: "RECORD", match: true },
      { text: " ", match: false },
      { text: "record", match: true },
    ]);
    expect(getHighlightSegments("record RECORD record", "record")).toHaveLength(5);
  });

  it("preserves Arabic text and excludes negated terms from highlighting", () => {
    const html = renderToStaticMarkup(<Highlight text="تقرير المستند الرسمي" query="تقرير -مسودة" />);
    expect(html).toContain("<mark");
    expect(html).toContain(">تقرير</mark>");
    expect(html.replaceAll("<mark>", "").replaceAll("</mark>", "")).toBe("تقرير المستند الرسمي");
    expect(getHighlightSegments("draft record", "record -draft").filter((part) => part.match)).toEqual([
      { text: "record", match: true },
    ]);
  });

  it("does not remove letters that happen to occur in operator names", () => {
    const html = renderToStaticMarkup(<Highlight text="RECORD" query="RECORD" />);
    expect(html).toContain(">RECORD</mark>");
  });
});
