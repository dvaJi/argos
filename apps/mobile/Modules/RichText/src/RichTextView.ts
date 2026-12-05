import { processColor, registerView, viewPropsSetters, type ColorValue, type SharedViewProps } from "nitro-ui-renderer";
import { RichText, type RichSpan } from "./RichText.nitro";

/** Props for {@link RichTextView}. */
export interface RichTextViewProps extends Omit<SharedViewProps, "children"> {
  spans: Array<RichSpan>;
  color?: ColorValue;
  linkColor?: ColorValue;
  codeColor?: ColorValue;
  codeBackground?: ColorValue;
  fontSize?: number;
  lineHeight?: number;
  bold?: boolean;
  onLinkPress?: (url: string) => void;
}

declare module "nitro-ui-renderer" {
  interface ViewDefinitionMap {
    AppRichText: { view: RichText; props: RichTextViewProps };
  }
}

/** A wrapping paragraph of styled runs. Android only: check `Platform.OS` before mounting. */
export const RichTextView = registerView("AppRichText", () => new RichText(), {
  ...viewPropsSetters,
  spans: (view, value) => {
    view.spans = value ?? [];
  },
  color: (view, value) => {
    view.color = value === undefined ? 0x000000ff : processColor(value);
  },
  linkColor: (view, value) => {
    view.linkColor = value === undefined ? 0x0a84ffff : processColor(value);
  },
  codeColor: (view, value) => {
    view.codeColor = value === undefined ? 0x000000ff : processColor(value);
  },
  codeBackground: (view, value) => {
    view.codeBackground = value === undefined ? 0x00000000 : processColor(value);
  },
  fontSize: (view, value) => {
    view.fontSize = value ?? 17;
  },
  lineHeight: (view, value) => {
    view.lineHeight = value;
  },
  bold: (view, value) => {
    view.bold = value ?? false;
  },
  onLinkPress: (view, value) => {
    view.onLinkPress = value;
  },
});
