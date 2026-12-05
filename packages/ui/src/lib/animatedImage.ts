/**
 * True for images that are GIFs by MIME type, data URL or file extension.
 *
 * Cached chat images (`imgcache://<name>`) reach this without a MIME type, so
 * the extension is what identifies them.
 */
export function isGifImage(src: string | undefined, mimeType?: string): boolean {
  if (mimeType && /^image\/gif$/i.test(mimeType)) {
    return true;
  }
  if (!src) {
    return false;
  }
  if (/^data:image\/gif[;,]/i.test(src)) {
    return true;
  }
  let url: URL;
  try {
    url = new URL(src, "http://local");
  } catch {
    return false;
  }
  // `imgcache://` is not hierarchical: the file name is the host and the path is empty.
  return /\.gif$/i.test(url.pathname || url.hostname);
}
