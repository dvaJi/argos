// A small markdown parser for chat replies: the CommonMark/GFM subset agents actually
// write (headings, paragraphs, lists, task items, fenced code, quotes, tables, rules,
// emphasis, inline code, strikethrough, links). It is streaming-tolerant: an unclosed
// fence renders as code so far, and an unclosed `**` or backtick stays literal text
// until its closing marker arrives, so partial replies don't flicker between styles.

export type Span = {
  text: string;
  bold?: boolean;
  italic?: boolean;
  code?: boolean;
  strike?: boolean;
  link?: string;
};

export type ListItem = { spans: Array<Span>; depth: number; checked: boolean | null };
export type TableAlign = "left" | "center" | "right" | null;

export type Block =
  | { type: "heading"; level: number; spans: Array<Span> }
  | { type: "paragraph"; spans: Array<Span> }
  | { type: "list"; ordered: boolean; start: number; items: Array<ListItem> }
  | { type: "code"; lang: string; text: string }
  | { type: "quote"; blocks: Array<Block> }
  | { type: "table"; header: Array<Array<Span>>; align: Array<TableAlign>; rows: Array<Array<Array<Span>>> }
  | { type: "rule" };

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^`\s]*)/;
const HEADING = /^ {0,3}(#{1,6})(?:\s+(.*?))?\s*#*\s*$/;
const RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const QUOTE = /^ {0,3}>\s?/;
const LIST_ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const TASK = /^\[([ xX])\]\s+/;
const TABLE_SEPARATOR = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;

export function parseMarkdown(source: string): Array<Block> {
  return parseLines(source.replaceAll(/\r\n?/g, "\n").split("\n"));
}

function parseLines(lines: Array<string>): Array<Block> {
  const blocks: Array<Block> = [];
  let paragraph: Array<string> = [];
  const flushParagraph = () => {
    if (paragraph.length > 0) {
      blocks.push({ type: "paragraph", spans: parseInline(paragraph.join("\n")) });
    }
    paragraph = [];
  };

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (!line.trim()) {
      flushParagraph();
      continue;
    }

    const fence = line.match(FENCE);
    if (fence) {
      flushParagraph();
      const marker = fence[1];
      const body: Array<string> = [];
      index++;
      while (index < lines.length && !isClosingFence(lines[index], marker)) {
        body.push(lines[index++]);
      }
      blocks.push({ type: "code", lang: fence[2] ?? "", text: body.join("\n") });
      continue;
    }

    const heading = line.match(HEADING);
    if (heading) {
      flushParagraph();
      blocks.push({ type: "heading", level: heading[1].length, spans: parseInline(heading[2] ?? "") });
      continue;
    }

    if (RULE.test(line)) {
      flushParagraph();
      blocks.push({ type: "rule" });
      continue;
    }

    if (line.includes("|") && index + 1 < lines.length && TABLE_SEPARATOR.test(lines[index + 1])) {
      flushParagraph();
      const header = splitRow(line);
      const align = splitRow(lines[index + 1]).map(parseAlign);
      const rows: Array<Array<Array<Span>>> = [];
      index += 2;
      while (index < lines.length && lines[index].includes("|") && lines[index].trim()) {
        rows.push(splitRow(lines[index]).map(parseInline));
        index++;
      }
      index--;
      blocks.push({ type: "table", header: header.map(parseInline), align, rows });
      continue;
    }

    if (QUOTE.test(line)) {
      flushParagraph();
      const quoted: Array<string> = [];
      while (index < lines.length && QUOTE.test(lines[index])) {
        quoted.push(lines[index++].replace(QUOTE, ""));
      }
      index--;
      blocks.push({ type: "quote", blocks: parseLines(quoted) });
      continue;
    }

    const item = line.match(LIST_ITEM);
    if (item && !(paragraph.length > 0 && !/^\d/.test(item[2]) && item[1].length > 0)) {
      flushParagraph();
      const baseIndent = item[1].length;
      const ordered = /^\d/.test(item[2]);
      const list: Block & { type: "list" } = {
        type: "list",
        ordered,
        start: ordered ? Number.parseInt(item[2], 10) : 1,
        items: [],
      };
      while (index < lines.length) {
        const current = lines[index];
        const match = current.match(LIST_ITEM);
        if (match) {
          const depth = Math.max(0, Math.floor((match[1].length - baseIndent) / 2));
          const task = match[3].match(TASK);
          list.items.push({
            depth,
            checked: task ? task[1] !== " " : null,
            spans: parseInline(task ? match[3].slice(task[0].length) : match[3]),
          });
          index++;
          continue;
        }
        // An indented line continues the previous item; anything else ends the list.
        const last = list.items.at(-1);
        if (current.trim() && /^\s{2,}/.test(current) && last) {
          last.spans = mergeSpans([...last.spans, { text: "\n" }, ...parseInline(current.trim())]);
          index++;
          continue;
        }
        break;
      }
      index--;
      blocks.push(list);
      continue;
    }

    paragraph.push(line);
  }
  flushParagraph();
  return blocks;
}

function isClosingFence(line: string, marker: string): boolean {
  const trimmed = line.trim();
  return trimmed.startsWith(marker) && trimmed.replaceAll(/[`~]/g, "") === "" && trimmed.length >= marker.length;
}

function splitRow(line: string): Array<string> {
  let row = line.trim();
  if (row.startsWith("|")) {
    row = row.slice(1);
  }
  if (row.endsWith("|") && !row.endsWith(String.raw`\|`)) {
    row = row.slice(0, -1);
  }
  // Split on unescaped pipes (no regex lookbehind, to stay portable across JS engines).
  const cells: Array<string> = [];
  let cell = "";
  for (let index = 0; index < row.length; index++) {
    if (row[index] === "\\" && row[index + 1] === "|") {
      cell += "|";
      index++;
    } else if (row[index] === "|") {
      cells.push(cell.trim());
      cell = "";
    } else {
      cell += row[index];
    }
  }
  cells.push(cell.trim());
  return cells;
}

function parseAlign(cell: string): TableAlign {
  const left = cell.startsWith(":");
  const right = cell.endsWith(":");
  if (left && right) {
    return "center";
  }
  if (right) {
    return "right";
  }
  if (left) {
    return "left";
  }
  return null;
}

type Style = Omit<Span, "text">;

/** Parses inline markdown into styled runs. Unmatched markers stay literal text. */
export function parseInline(text: string): Array<Span> {
  return mergeSpans(parseInlineWith(text, {}));
}

function parseInlineWith(text: string, style: Style): Array<Span> {
  const spans: Array<Span> = [];
  let buffer = "";
  const flush = () => {
    if (buffer) {
      spans.push({ ...style, text: buffer });
    }
    buffer = "";
  };

  let index = 0;
  while (index < text.length) {
    const char = text[index];
    const rest = text.slice(index);

    // Backslash escapes for markdown punctuation.
    if (char === "\\" && index + 1 < text.length && /[\\`*_~[\]()#+\-.!|<>]/.test(text[index + 1])) {
      buffer += text[index + 1];
      index += 2;
      continue;
    }

    // Inline code: a run of backticks closed by the same run.
    if (char === "`") {
      const run = rest.match(/^`+/)?.[0] ?? "`";
      const close = text.indexOf(run, index + run.length);
      if (close !== -1) {
        flush();
        const inner = text.slice(index + run.length, close);
        spans.push({
          ...style,
          code: true,
          text: inner.length > 2 && inner.startsWith(" ") && inner.endsWith(" ") ? inner.slice(1, -1) : inner,
        });
        index = close + run.length;
        continue;
      }
      buffer += run;
      index += run.length;
      continue;
    }

    // [label](url)
    if (char === "[") {
      const link = rest.match(/^\[([^\]\n]*)\]\(\s*(<[^>]*>|[^)\s]+)(?:\s+"[^"]*")?\s*\)/);
      if (link) {
        flush();
        const url = link[2].replaceAll(/^<|>$/g, "");
        spans.push(...parseInlineWith(link[1] || url, { ...style, link: url }));
        index += link[0].length;
        continue;
      }
    }

    // <https://autolink>
    if (char === "<") {
      const auto = rest.match(/^<(https?:\/\/[^>\s]+)>/);
      if (auto) {
        flush();
        spans.push({ ...style, text: auto[1], link: auto[1] });
        index += auto[0].length;
        continue;
      }
    }

    // Bare URLs, minus trailing punctuation.
    if ((char === "h" || char === "H") && !style.link && /^https?:\/\//i.test(rest) && !/\w$/.test(buffer)) {
      const url = (rest.match(/^https?:\/\/[^\s<>)\]]+/i)?.[0] ?? "").replace(/[.,;:!?'"]+$/, "");
      flush();
      spans.push({ ...style, text: url, link: url });
      index += url.length;
      continue;
    }

    // Emphasis and strikethrough.
    const delimiter =
      rest.startsWith("**") || rest.startsWith("__") || rest.startsWith("~~")
        ? rest.slice(0, 2)
        : char === "*" || char === "_"
          ? char
          : null;
    if (delimiter) {
      const close = findClosing(text, index, delimiter);
      if (close !== -1) {
        flush();
        const inner = text.slice(index + delimiter.length, close);
        const nested: Style =
          delimiter === "~~"
            ? { ...style, strike: true }
            : delimiter.length === 2
              ? { ...style, bold: true }
              : { ...style, italic: true };
        spans.push(...parseInlineWith(inner, nested));
        index = close + delimiter.length;
        continue;
      }
      buffer += delimiter;
      index += delimiter.length;
      continue;
    }

    buffer += char;
    index++;
  }
  flush();
  return spans;
}

/** Index of the delimiter that closes the one at `open`, or -1. Follows CommonMark's flanking rules loosely. */
function findClosing(text: string, open: number, delimiter: string): number {
  const after = text[open + delimiter.length];
  if (after === undefined || /\s/.test(after)) {
    return -1;
  }
  // `_` inside a word (snake_case) is not emphasis.
  if (delimiter[0] === "_" && open > 0 && /\w/.test(text[open - 1])) {
    return -1;
  }
  let search = open + delimiter.length + 1;
  while (search <= text.length - delimiter.length) {
    const found = text.indexOf(delimiter, search);
    if (found === -1) {
      return -1;
    }
    const before = text[found - 1];
    const next = text[found + delimiter.length];
    const doubled = delimiter.length === 1 && next === delimiter;
    const closesWord = delimiter[0] !== "_" || next === undefined || !/\w/.test(next);
    if (!/\s/.test(before) && !doubled && closesWord && !insideCode(text, open, found)) {
      return found;
    }
    search = found + (doubled ? 2 : 1);
  }
  return -1;
}

function insideCode(text: string, from: number, to: number): boolean {
  const ticks = text.slice(from, to).split("`").length - 1;
  return ticks % 2 === 1;
}

function sameStyle(a: Span, b: Span): boolean {
  return a.bold === b.bold && a.italic === b.italic && a.code === b.code && a.strike === b.strike && a.link === b.link;
}

function mergeSpans(spans: Array<Span>): Array<Span> {
  const merged: Array<Span> = [];
  for (const span of spans) {
    if (!span.text) {
      continue;
    }
    const last = merged.at(-1);
    if (last && sameStyle(last, span)) {
      last.text += span.text;
    } else {
      merged.push({ ...span });
    }
  }
  return merged;
}

/** Plain text of a run list (iOS fallback, accessibility). */
export function spansToText(spans: Array<Span>): string {
  return spans.map((span) => span.text).join("");
}

/** Markdown split at blank lines outside code fences, for list virtualization. */
export function splitBlocks(text: string): Array<string> {
  const blocks: Array<string> = [];
  let current: Array<string> = [];
  let fenced = false;
  for (const line of text.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
    }
    if (!fenced && line.trim() === "" && current.length > 0) {
      blocks.push(current.join("\n"));
      current = [];
    } else if (fenced || line.trim() !== "") {
      current.push(line);
    }
  }
  if (current.length > 0) {
    blocks.push(current.join("\n"));
  }
  return blocks;
}
