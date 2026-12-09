/**
 * Shared edge-case values for story fixtures, so "long name" or "broken image"
 * means the same thing for every component. When a real UI bug turns up, add
 * the input that caused it here (or to the component's fixtures) so every
 * future change is checked against it.
 */

const LOREM =
  "Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. ";

/** Prose of exactly `length` characters (wraps on spaces). */
export const longText = (length: number): string => LOREM.repeat(Math.ceil(length / LOREM.length)).slice(0, length);

export const edge = {
  empty: "",
  whitespace: "   \n\n   ",
  longText,
  /** No spaces at all, so it only wraps if the component allows breaking words. */
  unbreakable: "x".repeat(300),
  longUrl: `https://example.com/${"very-long-path-segment/".repeat(12)}?query=${"a".repeat(80)}`,
  longFileName: "a-really-long-file-name-that-never-ends-and-keeps-going-forever-v2-final-FINAL-really.tsx",
  longPath: `apps/${"deeply/nested/".repeat(8)}component/index.tsx`,
  emojiAndCjk: "报告📊_résumé_👩‍👩‍👧‍👦_データ.pdf",
  rtl: "مرحبا بالعالم، هذا نص طويل لاختبار الاتجاه من اليمين إلى اليسار",
  multiline: "first line\nsecond line\n\n\nafter blank lines\n".repeat(6),
  /** Resolves to a 404 so `<img>` fallbacks/alt handling are exercised. */
  brokenImageUrl: "/__storybook_missing_image__.png",
  /** A real (tiny) image so the happy path has a thumbnail without network. */
  sampleImageUrl:
    "data:image/svg+xml;utf8," +
    encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#6366f1"/><stop offset="1" stop-color="#14b8a6"/></linearGradient></defs><rect width="64" height="64" fill="url(#g)"/></svg>',
    ),
  hugeNumber: 1_234_567_890,
  zero: 0,
} as const;
