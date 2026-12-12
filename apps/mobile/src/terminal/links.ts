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

/** The part of xterm's buffer line the cell mapping needs. */
type CellLine = {
  readonly length: number;
  getCell(column: number): { getChars(): string; getWidth(): number } | undefined;
};

/**
 * A row's text, and for each column the index in that text of its character. The two differ
 * after wide characters (two columns) and combining ones (several code units in one column).
 */
export function cellText(line: CellLine): { text: string; indexes: Array<number> } {
  let text = "";
  let lead = 0;
  const indexes: Array<number> = [];
  for (let column = 0; column < line.length; column += 1) {
    const cell = line.getCell(column);
    // Width 0 is the second half of a wide character: it belongs to the first half.
    if (cell?.getWidth() !== 0) {
      lead = text.length;
      text += cell?.getChars() || " ";
    }
    indexes.push(lead);
  }
  return { text, indexes };
}

/** Like `wordBounds`, in terminal columns: wide characters count with both their columns. */
export function wordColumns(line: CellLine, column: number): { start: number; end: number } {
  const { text, indexes } = cellText(line);
  const index = indexes[column];
  if (index === undefined) {
    return { start: column, end: column };
  }
  const word = wordBounds(text, index);
  return {
    start: indexes.findIndex((at) => at >= word.start),
    end: indexes.findLastIndex((at) => at <= word.end),
  };
}
