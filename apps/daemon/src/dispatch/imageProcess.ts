import type zod from "zod";
import { imageProcessRoute } from "@argos/shared-contracts/routes";

type ImageProcessInput = zod.infer<typeof imageProcessRoute.input>;
type ImageProcessOutput = zod.infer<typeof imageProcessRoute.output>;

/**
 * Image processing for the "image.process" route, built on Bun's native
 * Image pipeline.
 *
 * Supported operations: metadata, resize ("inside"/"fill"), and encode to
 * jpeg/png/webp (direct format ops or via toFormat). The pipeline provides
 * no compositing, GIF encode, SVG decode, or raw pixel access.
 */
export async function processImageOperations(input: ImageProcessInput): Promise<ImageProcessOutput> {
  const inputBytes = Buffer.from(input.imageBase64, "base64");
  let pipeline = new Bun.Image(inputBytes);
  let metadataResult: ImageProcessOutput["metadata"] | undefined;

  for (const op of input.operations) {
    switch (op.type) {
      case "metadata": {
        // Metadata always describes the original input bytes, not the
        // post-transform pixels.
        const meta = await new Bun.Image(inputBytes).metadata();
        metadataResult = {
          width: meta.width,
          height: meta.height,
          format: meta.format,
        };
        break;
      }
      case "resize": {
        pipeline = pipeline.resize(op.width, op.height, {
          fit: op.fit,
          withoutEnlargement: op.withoutEnlargement,
        });
        break;
      }
      case "jpeg": {
        pipeline = pipeline.jpeg({ quality: op.quality });
        break;
      }
      case "png": {
        pipeline = pipeline.png();
        break;
      }
      case "webp": {
        pipeline = pipeline.webp({ quality: op.quality });
        break;
      }
      case "toFormat": {
        if (op.format === "jpeg") {
          pipeline = pipeline.jpeg(op.quality !== undefined ? { quality: op.quality } : undefined);
        } else if (op.format === "png") {
          pipeline = pipeline.png();
        } else {
          pipeline = pipeline.webp(op.quality !== undefined ? { quality: op.quality } : undefined);
        }
        break;
      }
    }
  }

  const resultBuffer = await pipeline.buffer();
  return imageProcessRoute.output.parse({
    imageBase64: Buffer.from(resultBuffer).toString("base64"),
    metadata: metadataResult,
  });
}
