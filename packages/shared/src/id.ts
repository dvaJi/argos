const ALPHABET = "useandom-26T198340PX75pxJACKVERYMINDBUSHWOLF_GQZbfghjklqvwyzrict";

/**
 * URL-safe random id (same alphabet and default size as nanoid). Works in
 * Node, Bun and the browser via Web Crypto.
 */
export function randomId(size = 21): string {
  const bytes = crypto.getRandomValues(new Uint8Array(size));
  let id = "";
  for (let i = 0; i < size; i += 1) {
    // 64 symbols, so masking to 6 bits keeps the distribution uniform.
    id += ALPHABET[bytes[i] & 63];
  }
  return id;
}
