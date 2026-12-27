import fs from "fs/promises";
import os from "os";
import path from "path";
import { zipSync, strToU8 } from "fflate";
import { afterEach, describe, expect, it } from "vitest";
import { CsvFileAdapter } from "@argos/file-adapters/CsvFileAdapter";
import { OpenDocumentFileAdapter } from "@argos/file-adapters/OpenDocumentFileAdapter";
import { PptFileAdapter } from "@argos/file-adapters/PptFileAdapter";
import { RtfFileAdapter } from "@argos/file-adapters/RtfFileAdapter";
import { extractXmlText } from "@argos/file-adapters/xmlText";

describe("file adapters", () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await Promise.all(tempDirs.map((dir) => fs.rm(dir, { recursive: true, force: true })));
    tempDirs.length = 0;
  });

  async function createTempFile(name: string, content: string | Buffer): Promise<string> {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "argos-file-adapter-"));
    tempDirs.push(tempDir);
    const filePath = path.join(tempDir, name);
    await fs.writeFile(filePath, content);
    return filePath;
  }

  it("generates table previews for TSV files", async () => {
    const filePath = await createTempFile("people.tsv", "Name\tRole\nAda\tEngineer\nGrace\tAdmiral\n");
    const adapter = new CsvFileAdapter(filePath, 1024 * 1024);

    const content = await adapter.getLLMContent();

    expect(content).toContain("* **Total Columns:** 2");
    expect(content).toContain("1. Name");
    expect(content).toContain("| Name | Role |");
    expect(content).toContain("| Ada | Engineer |");
  });

  it("extracts readable text from RTF files", async () => {
    const filePath = await createTempFile("note.rtf", "{\\rtf1\\ansi Hello\\par World}");
    const adapter = new RtfFileAdapter(filePath, 1024 * 1024);

    const content = await adapter.getContent();

    expect(content).toBe("Hello\nWorld");
  });

  it("extracts text from OpenDocument content.xml", async () => {
    const archive = Buffer.from(
      zipSync({
        "content.xml": strToU8(`<?xml version="1.0" encoding="UTF-8"?>
          <office:document-content
            xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
            xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0">
            <office:body>
              <office:text>
                <text:h>Quarterly Notes</text:h>
                <text:p>Revenue increased.</text:p>
              </office:text>
            </office:body>
          </office:document-content>`),
      }),
    );
    const filePath = await createTempFile("notes.odt", archive);
    const adapter = new OpenDocumentFileAdapter(filePath, 1024 * 1024);

    const content = await adapter.getContent();

    expect(content).toContain("Quarterly Notes");
    expect(content).toContain("Revenue increased.");
  });
  it("keeps OpenDocument inline spans, spaces and entities in one paragraph", async () => {
    const archive = Buffer.from(
      zipSync({
        "content.xml": strToU8(
          `<office:document-content><office:meta><text:p>skip me</text:p></office:meta><office:body><office:text>` +
            `<text:p>Hello <text:span text:style-name="b">world</text:span>,<text:s/>R&amp;D &lt;3</text:p>` +
            `<text:p/><text:h>Next<text:tab/>part</text:h></office:text></office:body></office:document-content>`,
        ),
      }),
    );
    const filePath = await createTempFile("inline.odt", archive);
    const adapter = new OpenDocumentFileAdapter(filePath, 1024 * 1024);

    expect(await adapter.getContent()).toBe("Hello world, R&D <3\nNext\tpart");
  });

  it("extracts slide text from PPTX files paragraph by paragraph", async () => {
    const slide = (body: string) =>
      strToU8(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld><p:cSld><p:spTree><p:sp><p:txBody>${body}</p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
      );
    const archive = Buffer.from(
      zipSync({
        "ppt/slides/slide1.xml": slide(
          `<a:p><a:r><a:rPr lang="en-US"/><a:t>Quarterly </a:t></a:r><a:r><a:t>Review</a:t></a:r></a:p>` +
            `<a:p><a:r><a:t xml:space="preserve">Line one</a:t></a:r><a:br><a:rPr lang="en-US"/></a:br><a:r><a:t>Q&amp;A</a:t></a:r></a:p>`,
        ),
        "ppt/slides/slide2.xml": slide(`<a:p><a:r><a:t>Thanks</a:t></a:r></a:p>`),
        "ppt/presentation.xml": strToU8("<p:presentation/>"),
      }),
    );
    const filePath = await createTempFile("deck.pptx", archive);
    const adapter = new PptFileAdapter(filePath, 1024 * 1024);

    expect(await adapter.getContent()).toBe("Slide 1:\nQuarterly Review\nLine one\nQ&A\n\nSlide 2:\nThanks");
  });
});

describe("extractXmlText", () => {
  it("skips comments, processing instructions and attributes containing >", () => {
    const xml = `<?xml version="1.0"?><!-- <p>hidden</p> --><doc><p title="a > b">One &#x263A; &#65;</p><p><![CDATA[<raw> & text]]></p></doc>`;
    expect(extractXmlText(xml, { blocks: new Set(["p"]) })).toEqual(["One \u263A A", "<raw> & text"]);
  });

  it("only collects text inside the root and text elements", () => {
    const xml = `<doc><head><t>no</t></head><body><p><x>no</x><t>yes</t></p></body></doc>`;
    expect(extractXmlText(xml, { root: "body", blocks: new Set(["p"]), textElements: new Set(["t"]) })).toEqual([
      "yes",
    ]);
  });

  it("matches namespaced elements by local name", () => {
    const xml = `<o:document-content><o:body><t:p>Hello <t:span>world</t:span><t:tab/>next</t:p></o:body></o:document-content>`;
    expect(
      extractXmlText(xml, {
        root: "office:body",
        blocks: new Set(["text:p"]),
        inline: { "text:tab": "\t" },
      }),
    ).toEqual(["Hello world\tnext"]);
  });
});
