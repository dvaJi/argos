// Finds the URL under a tap, or the word under a long press, in terminal text.
// The page joins a wrapped line's rows first for URLs.

const URL_PATTERN = /https?:\/\/[^\s"'<>`]+/g;
/** Punctuation that usually ends a sentence, not the URL. */
const TRAILING = /[.,;:!?)\]}]+$/;

/** The http(s) URL covering `column` (0-based) in `text`, or null. */
export function urlAt(text: string, column: number): string | null {
  for (const match of text.matchAll(URL_PATTERN)) {
    const url = match[0].replace(TRAILING, "");
    const start = match.index ?? 0;
    if (column >= start && column < start + url.length) {
      return url;
    }
  }
  return null;
}

/**
 * The columns [start, end] (inclusive) of the word covering `column`: a run of non-space
 * characters, like a path or a flag. A space selects just itself.
 */
export function wordBounds(text: string, column: number): { start: number; end: number } {
  const isWord = (index: number) => index >= 0 && index < text.length && !/\s/.test(text[index] ?? " ");
  if (!isWord(column)) {
    return { start: column, end: column };
  }
  let start = column;
  let end = column;
  while (isWord(start - 1)) {
    start -= 1;
  }
  while (isWord(end + 1)) {
    end += 1;
  }
  return { start, end };
}
