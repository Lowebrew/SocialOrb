// Text helpers shared by pages, emails and the worker.

const segmenter = typeof Intl !== "undefined" && "Segmenter" in Intl ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;

// Splits into user-visible characters, so emoji (incl. flags and ZWJ sequences) stay whole.
function graphemes(text: string): string[] {
  return segmenter ? Array.from(segmenter.segment(text), (s) => s.segment) : Array.from(text);
}

// At most `max` visible characters; adds "…" when cut. Never splits an emoji.
export function truncate(text: string, max: number): string {
  const chars = graphemes(text);
  if (chars.length <= max) return text;
  return chars.slice(0, Math.max(1, max - 1)).join("").trimEnd() + "…";
}
