import { describe, expect, test } from "bun:test";
import { parseInline, parseMarkdown, splitBlocks } from "./markdown";

describe("inline markdown", () => {
  test("emphasis, code, strikethrough and links become styled runs", () => {
    expect(parseInline("Plain **bold** *it* `code` ~~gone~~ [docs](https://x.dev)")).toEqual([
      { text: "Plain " },
      { text: "bold", bold: true },
      { text: " " },
      { text: "it", italic: true },
      { text: " " },
      { text: "code", code: true },
      { text: " " },
      { text: "gone", strike: true },
      { text: " " },
      { text: "docs", link: "https://x.dev" },
    ]);
  });

  test("nested emphasis and bold inside a link", () => {
    expect(parseInline("**bold _and italic_**")).toEqual([
      { text: "bold ", bold: true },
      { text: "and italic", bold: true, italic: true },
    ]);
  });

  test("unclosed markers stay literal while a reply streams", () => {
    expect(parseInline("half **bold")).toEqual([{ text: "half **bold" }]);
    expect(parseInline("run `npm i")).toEqual([{ text: "run `npm i" }]);
  });

  test("snake_case, math and lone asterisks are not emphasis", () => {
    expect(parseInline("use snake_case_name here")).toEqual([{ text: "use snake_case_name here" }]);
    expect(parseInline("2 * 3 * 4")).toEqual([{ text: "2 * 3 * 4" }]);
  });

  test("markers inside inline code are literal", () => {
    expect(parseInline("`**not bold**` ok")).toEqual([{ text: "**not bold**", code: true }, { text: " ok" }]);
  });

  test("bare and angle-bracket URLs link without trailing punctuation", () => {
    expect(parseInline("see https://a.dev/x. and <https://b.dev>")).toEqual([
      { text: "see " },
      { text: "https://a.dev/x", link: "https://a.dev/x" },
      { text: ". and " },
      { text: "https://b.dev", link: "https://b.dev" },
    ]);
  });

  test("backslash escapes", () => {
    expect(parseInline(String.raw`\*literal\*`)).toEqual([{ text: "*literal*" }]);
  });
});

describe("block markdown", () => {
  test("headings, paragraphs, rules", () => {
    expect(parseMarkdown("# Title\n\nFirst line\nsecond line\n\n---\n## Next ##")).toEqual([
      { type: "heading", level: 1, spans: [{ text: "Title" }] },
      { type: "paragraph", spans: [{ text: "First line\nsecond line" }] },
      { type: "rule" },
      { type: "heading", level: 2, spans: [{ text: "Next" }] },
    ]);
  });

  test("fenced code keeps content verbatim and tolerates a missing closing fence", () => {
    expect(parseMarkdown("```ts\nconst a = **1**;\n```\nafter")).toEqual([
      { type: "code", lang: "ts", text: "const a = **1**;" },
      { type: "paragraph", spans: [{ text: "after" }] },
    ]);
    expect(parseMarkdown("```sh\nbun install")).toEqual([{ type: "code", lang: "sh", text: "bun install" }]);
  });

  test("bullet, ordered, nested and task lists", () => {
    const [list] = parseMarkdown("- one\n  - nested **b**\n- [x] done\n- [ ] todo");
    expect(list).toEqual({
      type: "list",
      ordered: false,
      start: 1,
      items: [
        { depth: 0, checked: null, spans: [{ text: "one" }] },
        { depth: 1, checked: null, spans: [{ text: "nested " }, { text: "b", bold: true }] },
        { depth: 0, checked: true, spans: [{ text: "done" }] },
        { depth: 0, checked: false, spans: [{ text: "todo" }] },
      ],
    });
    expect(parseMarkdown("3. three\n4. four")[0]).toMatchObject({ type: "list", ordered: true, start: 3 });
  });

  test("tables with alignment and escaped pipes", () => {
    expect(parseMarkdown("| Skill | Use |\n|:--|--:|\n| `a` | x \\| y |\n\nafter")).toEqual([
      {
        type: "table",
        header: [[{ text: "Skill" }], [{ text: "Use" }]],
        align: ["left", "right"],
        rows: [[[{ text: "a", code: true }], [{ text: "x | y" }]]],
      },
      { type: "paragraph", spans: [{ text: "after" }] },
    ]);
  });

  test("splitting for virtualized lists keeps fences together", () => {
    expect(splitBlocks("first\n\nsecond")).toEqual(["first", "second"]);
    expect(splitBlocks("a\n```\n\n```\n\nb")).toEqual(["a\n```\n\n```", "b"]);
    expect(splitBlocks("\n\none\n\n")).toEqual(["one"]);
  });

  test("block quotes parse their own blocks", () => {
    expect(parseMarkdown("> **Note**\n> - item")).toEqual([
      {
        type: "quote",
        blocks: [
          { type: "paragraph", spans: [{ text: "Note", bold: true }] },
          { type: "list", ordered: false, start: 1, items: [{ depth: 0, checked: null, spans: [{ text: "item" }] }] },
        ],
      },
    ]);
  });
});
