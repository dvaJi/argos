import { BaseFileAdapter } from "./BaseFileAdapter";
import fs from "node:fs/promises";
import { unzip } from "fflate";
import { extractXmlText } from "./xmlText";
import type { XmlTextOptions } from "./xmlText";

// Slide text lives in <a:t> runs, grouped into <a:p> paragraphs.
const SLIDE_TEXT: XmlTextOptions = {
  blocks: new Set(["a:p"]),
  textElements: new Set(["a:t"]),
  inline: { "a:br": "\n" },
};

export class PptFileAdapter extends BaseFileAdapter {
  private fileContent: string | undefined;
  private maxFileSize: number;
  private textDecoder = new TextDecoder();

  constructor(filePath: string, maxFileSize: number) {
    super(filePath);
    this.maxFileSize = maxFileSize;
  }

  protected getFileDescription(): string | undefined {
    return "PowerPoint Presentation";
  }

  /**
   * Unzip a PPTX file and return slide files
   */
  private async unzipPresentation(): Promise<Array<{ name: string; content: Uint8Array }>> {
    const fileBuffer = await fs.readFile(this.filePath);
    const zipBuffer = new Uint8Array(fileBuffer.buffer, fileBuffer.byteOffset, fileBuffer.byteLength);

    return new Promise((resolve, reject) => {
      unzip(zipBuffer, (error, result) => {
        if (error) {
          reject(error);
        } else {
          // Filter out only the slide XML files
          const slideFiles = Object.keys(result)
            .filter((name) => /ppt\/slides\/slide\d+\.xml/.test(name))
            .map((name) => {
              return { name, content: result[name] };
            });
          resolve(slideFiles);
        }
      });
    });
  }

  async getContent(): Promise<string | undefined> {
    if (this.fileContent === undefined) {
      try {
        const stats = await fs.stat(this.filePath);

        if (stats.size > this.maxFileSize) {
          return `File too large to process (${stats.size} bytes, max: ${this.maxFileSize} bytes)`;
        }

        const slideFiles = await this.unzipPresentation();
        const slidesText: Array<string> = [];

        for (let i = 0; i < slideFiles.length; i++) {
          const file = slideFiles[i];
          const contents = this.textDecoder.decode(file.content);
          const textLines = extractXmlText(contents, SLIDE_TEXT);

          slidesText.push(`Slide ${i + 1}:\n${textLines.join("\n")}`);
        }

        this.fileContent = slidesText.join("\n\n");

        if (slidesText.length === 0) {
          this.fileContent = "No slides found in the presentation.";
        }
      } catch (error) {
        console.error("Error extracting text from PowerPoint:", error);
        this.fileContent = `Error processing PowerPoint file: ${(error as Error).message}`;
      }
    }

    return this.fileContent;
  }

  public async getLLMContent(): Promise<string | undefined> {
    try {
      const stats = await fs.stat(this.filePath);

      if (stats.size > this.maxFileSize) {
        return `File too large to process (${stats.size} bytes, max: ${this.maxFileSize} bytes)`;
      }

      const slideFiles = await this.unzipPresentation();

      const fileDescription = `
      # PowerPoint Presentation Description

      ## Basic PowerPoint Presentation Information
      * **Total Slides:** ${slideFiles.length}

      ## Slides Information\n`;

      // Generate preview for each slide
      const slidesContent = await Promise.all(
        slideFiles.map(async (file, index) => {
          const contents = this.textDecoder.decode(file.content);
          const textLines = extractXmlText(contents, SLIDE_TEXT);

          return `### Slide ${index + 1}
\`\`\`
${textLines.join("\n")}
\`\`\`
`;
        }),
      );

      return fileDescription + slidesContent.join("\n");
    } catch (error) {
      console.error("Error generating LLM content for PowerPoint:", error);
      return `Error processing PowerPoint file: ${(error as Error).message}`;
    }
  }

  async getThumbnail(): Promise<string | undefined> {
    return "";
  }
}
