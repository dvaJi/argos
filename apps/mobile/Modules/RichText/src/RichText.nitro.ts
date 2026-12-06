import { Android } from "nitro-core";
import type { View } from "nitro-ui-renderer/hybrids";

export * from "#nitro/RichText";

/** One run of text with uniform inline styling. */
export interface RichSpan {
  text: string;
  bold?: boolean;
  italic?: boolean;
  /** Monospace with the view's code colors. */
  code?: boolean;
  strike?: boolean;
  /** Makes the run tappable; taps call `onLinkPress` with this URL. */
  link?: string;
}

/**
 * A wrapping paragraph made of styled runs (bold, italic, inline code, strikethrough, links).
 * NitroUI's Label holds one plain string, so inline markdown needs its own view.
 * Android only for now; iOS renders the same runs as plain Text.
 */
@Android({ language: "kotlin", implementation: { className: "HybridRichText" } })
export declare class RichText extends View {
  public constructor();
  spans: Array<RichSpan>;
  /** Text color as 0xRRGGBBAA. */
  color: number;
  linkColor: number;
  codeColor: number;
  codeBackground: number;
  /** Positive text size in scaled pixels. */
  fontSize: number;
  /** Positive line height in the same units as fontSize. Undefined uses the font metrics. */
  lineHeight?: number;
  /** Renders every run bold (headings). */
  bold: boolean;
  onLinkPress?: (url: string) => void;
}
