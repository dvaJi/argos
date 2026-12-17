import { BaseFileAdapter } from "./BaseFileAdapter";
import fs from "node:fs/promises";
import path from "node:path";
import { unzip } from "fflate";
import { extractXmlText } from "./xmlText";
import type { XmlTextOptions } from "./xmlText";

// Text paragraphs, headings and list items under <office:body>; spreadsheet cells hold <text:p> too.
const BODY_TEXT: XmlTextOptions = {
  root: "office:body",
  blocks: new Set(["text:p", "text:h"]),
  inline: { "text:s": " ", "text:tab": "\t", "text:line-break": "\n" },
};

export class OpenDocumentFileAdapter extends BaseFileAdapter {
  private fileContent: string | undefined;
  private maxFileSize: number;
  private textDecoder = new TextDecoder();

  constructor(filePath: string, maxFileSize: number) {
    super(filePath);
    this.maxFileSize = maxFileSize;
  }

  protected getFileDescription(): string | undefined {
    const ext = path.extname(this.filePath).toLowerCase();
    if (ext === ".odp") {
      return "OpenDocument Presentation";
    }
    return "OpenDocument Text";
  }

  private async extractContentXml(): Promise<string | undefined> {
    const stats = await fs.stat(this.filePath);
    if (stats.size > this.maxFileSize) {
      return undefined;
    }

    const fileBuffer = await fs.readFile(this.filePath);
    const zipBuffer = new Uint8Array(fileBuffer.buffer, fileBuffer.byteOffset, fileBuffer.byteLength);

    return new Promise((resolve, reject) => {
      unzip(zipBuffer, (error, result) => {
        if (error) {
          reject(error);
          return;
        }

        const content = result["content.xml"];
        resolve(content ? this.textDecoder.decode(content) : undefined);
      });
    });
  }

  async getContent(): Promise<string | undefined> {
    if (this.fileContent === undefined) {
      try {
        const contentXml = await this.extractContentXml();
        if (!contentXml) {
          return undefined;
        }

        this.fileContent = extractXmlText(contentXml, BODY_TEXT).join("\n");
      } catch (error) {
        console.error("Error extracting text from OpenDocument file:", error);
        this.fileContent = `Error processing OpenDocument file: ${(error as Error).message}`;
      }
    }

    return this.fileContent;
  }

  public async getLLMContent(): Promise<string | undefined> {
    const content = await this.getContent();
    if (!content) {
      return undefined;
    }

    return `
    # OpenDocument File Description

    ## Document Content
    \`\`\`
    ${content}
    \`\`\`
    `;
  }

  async getThumbnail(): Promise<string | undefined> {
    return "";
  }
}
