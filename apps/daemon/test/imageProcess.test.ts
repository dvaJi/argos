import { describe, expect, it } from "bun:test";
import { imageProcessRoute } from "@argos/shared-contracts/routes";
import { processImageOperations } from "../src/dispatch/imageProcess";

// 1x1 red PNG
const PNG_1X1_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const makeInput = (operations: unknown[]) => imageProcessRoute.input.parse({ imageBase64: PNG_1X1_BASE64, operations });

const decodeMetadata = async (base64: string) => {
  return await new Bun.Image(Buffer.from(base64, "base64")).metadata();
};

describe("processImageOperations", () => {
  it("returns metadata for the original input", async () => {
    const result = await processImageOperations(makeInput([{ type: "metadata" }]));
    expect(result.metadata).toEqual({ width: 1, height: 1, format: "png" });
    // Re-encodes in the source format when no format op is given.
    expect((await decodeMetadata(result.imageBase64)).format).toBe("png");
  });

  it("metadata describes the input even when transforms precede it", async () => {
    const result = await processImageOperations(
      makeInput([
        { type: "resize", width: 8, height: 8, withoutEnlargement: false },
        { type: "jpeg", quality: 70 },
        { type: "metadata" },
      ]),
    );
    // Metadata describes the input bytes, not the transformed output.
    expect(result.metadata).toEqual({ width: 1, height: 1, format: "png" });
    const meta = await decodeMetadata(result.imageBase64);
    expect(meta.format).toBe("jpeg");
    expect(meta.width).toBe(8);
    expect(meta.height).toBe(8);
  });

  it("encodes webp", async () => {
    const result = await processImageOperations(makeInput([{ type: "webp", quality: 80 }]));
    expect((await decodeMetadata(result.imageBase64)).format).toBe("webp");
  });

  it("encodes png via toFormat", async () => {
    const result = await processImageOperations(makeInput([{ type: "toFormat", format: "png" }]));
    expect((await decodeMetadata(result.imageBase64)).format).toBe("png");
  });

  it("encodes jpeg with explicit quality via toFormat", async () => {
    const result = await processImageOperations(makeInput([{ type: "toFormat", format: "jpeg", quality: 90 }]));
    expect((await decodeMetadata(result.imageBase64)).format).toBe("jpeg");
  });

  it("rejects unsupported operations", () => {
    const cases = [
      [{ type: "gif" }],
      [{ type: "composite", buffers: [{ base64: PNG_1X1_BASE64, top: 0, left: 0 }] }],
      [{ type: "toFormat", format: "gif" }],
      [{ type: "toFormat", format: "raw" }],
      [{ type: "resize", width: 10, fit: "cover" }],
      [{ type: "resize", height: 10 }],
    ];
    for (const operations of cases) {
      const parsed = imageProcessRoute.input.safeParse({ imageBase64: PNG_1X1_BASE64, operations });
      expect(parsed.success).toBe(false);
    }
  });
});
