import type { McpIconSet } from "@argos/shared/presenter";

/**
 * Pick the variant for the current theme. Per the MCP spec, `dark` icons are
 * designed for dark backgrounds and `light` ones for light backgrounds.
 * Only validated image `data:` URIs from the host are ever returned.
 */
export function pickMcpIcon(set: McpIconSet | undefined, isDark: boolean): string | undefined {
  if (!set) {
    return undefined;
  }
  const preferred = isDark ? set.dark : set.light;
  const src = preferred ?? set.default ?? set.light ?? set.dark;
  return src?.startsWith("data:image/") ? src : undefined;
}
