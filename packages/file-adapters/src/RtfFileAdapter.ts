import { TextFileAdapter } from "./TextFileAdapter";

export class RtfFileAdapter extends TextFileAdapter {
  protected getFileDescription(): string | undefined {
    return "Rich Text Format File";
  }

  async getContent(): Promise<string | undefined> {
    const content = await super.getContent();
    if (!content) {
      return content;
    }

    return stripRtfToText(content);
  }
}

function stripRtfToText(content: string): string {
  return content
    .replaceAll(/\{\\(?:fonttbl|colortbl|stylesheet|info|pict)[\s\S]*?\}/g, "")
    .replaceAll(/\\par[d]?/g, "\n")
    .replaceAll(String.raw`\tab`, "\t")
    .replaceAll(/\\'[0-9a-fA-F]{2}/g, (match) => String.fromCharCode(Number.parseInt(match.slice(2), 16)))
    .replaceAll(/\\u(-?\d+)\??/g, (_match, code: string) => {
      const value = Number.parseInt(code, 10);
      return Number.isFinite(value) ? String.fromCharCode(value < 0 ? value + 65_536 : value) : "";
    })
    .replaceAll(/[{}]/g, "")
    .replaceAll(/\\[a-zA-Z]+-?\d* ?/g, "")
    .replaceAll(/\\[^a-zA-Z0-9]/g, "")
    .replaceAll(/[ \t]+\n/g, "\n")
    .replaceAll(/\n[ \t]+/g, "\n")
    .replaceAll(/\n{3,}/g, "\n\n")
    .trim();
}
