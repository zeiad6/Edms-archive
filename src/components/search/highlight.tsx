export interface SearchQueryToken {
  term: string;
  negated: boolean;
}

export interface HighlightSegment {
  text: string;
  match: boolean;
}

/** Split only on token boundaries; AND/OR inside ordinary words stay intact. */
export function tokenizeSearchQuery(query: string): SearchQueryToken[] {
  if (!query.trim()) return [];

  return query
    .trim()
    .split(/\s+/)
    .flatMap((raw) => {
      if (raw === "-" || /^(?:AND|OR)$/i.test(raw)) return [];
      const negated = raw.startsWith("-") && raw.length > 1;
      const term = negated ? raw.slice(1) : raw;
      return term ? [{ term, negated }] : [];
    });
}

/** Return matched and unmatched text without carrying RegExp lastIndex state. */
export function getHighlightSegments(text: string, query: string): HighlightSegment[] {
  const terms = tokenizeSearchQuery(query)
    .filter((token) => !token.negated)
    .map((token) => token.term);
  if (!text || terms.length === 0) return [{ text, match: false }];

  const alternatives = terms
    .map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .filter(Boolean);
  if (alternatives.length === 0) return [{ text, match: false }];

  const pattern = new RegExp(alternatives.join("|"), "giu");
  const segments: HighlightSegment[] = [];
  let lastIndex = 0;

  for (const match of text.matchAll(pattern)) {
    const index = match.index;
    if (index > lastIndex) segments.push({ text: text.slice(lastIndex, index), match: false });
    segments.push({ text: match[0], match: true });
    lastIndex = index + match[0].length;
  }
  if (lastIndex < text.length) segments.push({ text: text.slice(lastIndex), match: false });

  return segments.length > 0 ? segments : [{ text, match: false }];
}

export function Highlight({ text, query }: { text: string; query: string }) {
  const occurrences = new Map<string, number>();
  return (
    <>
      {getHighlightSegments(text, query).map((segment) => {
        const occurrence = (occurrences.get(segment.text) ?? 0) + 1;
        occurrences.set(segment.text, occurrence);
        const key = `${segment.match ? "match" : "text"}-${segment.text}-${occurrence}`;
        return segment.match ? (
          <mark key={key} className="rounded-[3px] bg-amber-200/70 px-0.5 text-foreground dark:bg-amber-500/30">
            {segment.text}
          </mark>
        ) : (
          <span key={key}>{segment.text}</span>
        );
      })}
    </>
  );
}
