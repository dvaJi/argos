import { NativeImage, nativeImage } from "electron";
import { callDaemonRoute } from "#/lib/daemonProxy";

/**
 * Vertically stitch multiple image buffers
 */
export async function stitchImagesVertically(imageBuffers: Buffer[]): Promise<NativeImage> {
  if (imageBuffers.length === 0) {
    throw new Error("No images to stitch");
  }

  if (imageBuffers.length === 1) {
    return nativeImage.createFromBuffer(imageBuffers[0]);
  }

  console.log(`Starting to stitch ${imageBuffers.length} images via daemon`);

  // Get metadata for all images via daemon
  const imageInfos = await Promise.all(
    imageBuffers.map(async (buffer, index) => {
      try {
        const result = await callDaemonRoute<{
          imageBase64: string;
          metadata?: { width?: number; height?: number; format?: string };
        }>("image.process", {
          imageBase64: buffer.toString("base64"),
          operations: [{ type: "metadata" }],
        });
        const metadata = result.metadata ?? {};
        console.log(`Image ${index + 1} dimensions: ${metadata.width}x${metadata.height}`);
        return {
          buffer,
          base64: buffer.toString("base64"),
          width: metadata.width || 0,
          height: metadata.height || 0,
          index,
        };
      } catch (error) {
        console.error(`Failed to get metadata for image ${index + 1}:`, error);
        throw error;
      }
    }),
  );

  // Calculate stitched image dimensions
  const maxWidth = Math.max(...imageInfos.map((info) => info.width));
  const totalHeight = imageInfos.reduce((sum, info) => sum + info.height, 0);

  console.log(`Stitched image dimensions: ${maxWidth}x${totalHeight}`);

  // Prepare composite operation
  const compositeBuffers: Array<{ base64: string; top: number; left: number }> = [];
  let currentTop = 0;

  for (const imageInfo of imageInfos) {
    // Calculate center position
    const left = Math.floor((maxWidth - imageInfo.width) / 2);

    compositeBuffers.push({
      base64: imageInfo.base64,
      top: currentTop,
      left: left,
    });

    console.log(`Image ${imageInfo.index + 1} will be placed at position (${left}, ${currentTop})`);
    currentTop += imageInfo.height;
  }

  // Execute composition via daemon
  const result = await callDaemonRoute<{ imageBase64: string }>("image.process", {
    imageBase64: imageBuffers[0].toString("base64"),
    operations: [
      {
        type: "composite",
        buffers: compositeBuffers,
      },
      { type: "png" },
    ],
  });

  const stitchedBuffer = Buffer.from(result.imageBase64, "base64");
  const stitchedImage = nativeImage.createFromBuffer(stitchedBuffer);

  console.log(`Successfully stitched ${imageBuffers.length} images via daemon`);
  return stitchedImage;
}
