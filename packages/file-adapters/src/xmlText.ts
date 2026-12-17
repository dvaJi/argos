export interface XmlTextOptions {
  /** Elements that start a new paragraph (e.g. `a:p`, `text:p`). */
  blocks: ReadonlySet<string>;
  /** Only collect text inside these elements (e.g. `a:t`). Collects all text when omitted. */
  textElements?: ReadonlySet<string>;
  /** Only collect text inside this element (e.g. `office:body`). */
  root?: string;
  /** Empty/self-closing elements replaced by a string (e.g. `text:tab` → `"\t"`). */
  inline?: Readonly<Record<string, string>>;
}

// Comments, CDATA, processing instructions/doctype, tags (attribute values may contain ">"), text.
const TOKEN =
  /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<[?!][\s\S]*?>|<(\/?)([^\s/>]+)(?:[^>"']|"[^"]*"|'[^']*')*?(\/?)>|([^<]+)/g;

const NAMED_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

const decodeEntities = (text: string): string =>
  text.replaceAll(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (match, entity: string) => {
    if (entity[0] !== "#") {
      return NAMED_ENTITIES[entity.toLowerCase()] ?? match;
    }
    const code =
      entity[1] === "x" || entity[1] === "X" ? Number.parseInt(entity.slice(2), 16) : Number(entity.slice(1));
    return Number.isFinite(code) && code <= 0x10_ff_ff ? String.fromCodePoint(code) : match;
  });

/**
 * Extracts the readable text of an XML document as trimmed, non-empty
 * paragraphs. Enough for office formats (PPTX slides, OpenDocument content),
 * which only need the text, not a document tree.
 */
export function extractXmlText(xml: string, options: XmlTextOptions): Array<string> {
  const paragraphs: Array<string> = [];
  let current = "";
  let rootDepth = options.root ? 0 : 1;
  let textDepth = options.textElements ? 0 : 1;

  const flush = () => {
    const paragraph = current.trim();
    if (paragraph) {
      paragraphs.push(paragraph);
    }
    current = "";
  };
  const collecting = () => rootDepth > 0 && textDepth > 0;

  for (const match of xml.matchAll(TOKEN)) {
    const [, cdata, closing, name, selfClosing, text] = match;
    if (text !== undefined || cdata !== undefined) {
      if (collecting()) {
        current += cdata ?? decodeEntities(text);
      }
      continue;
    }
    if (name === undefined) {
      continue; // comment, processing instruction or doctype
    }

    const isClose = closing === "/";
    const isEmpty = selfClosing === "/";
    if (options.blocks.has(name)) {
      flush();
    }
    // Inline replacements sit between text runs (e.g. <a:br> next to <a:t>), so only the root gates them.
    const replacement = isClose ? undefined : options.inline?.[name];
    if (replacement !== undefined && rootDepth > 0) {
      current += replacement;
    }
    if (isEmpty) {
      continue;
    }
    const delta = isClose ? -1 : 1;
    if (name === options.root) {
      rootDepth += delta;
    }
    if (options.textElements?.has(name)) {
      textDepth += delta;
    }
  }

  flush();
  return paragraphs;
}
