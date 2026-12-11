import { registerView, viewPropsSetters } from "nitro-ui-renderer";
import type { SharedViewProps } from "nitro-ui-renderer";
import { WebView } from "./WebView.nitro";

/** Props for {@link ArtifactWebView}. */
export interface WebViewProps extends Omit<SharedViewProps, "children"> {
  html?: string;
  url?: string;
  javaScriptEnabled?: boolean;
  linkHandling?: "external" | "internal";
}

declare module "nitro-ui-renderer" {
  interface ViewDefinitionMap {
    AppWebView: { view: WebView; props: WebViewProps };
  }
}

/** An embedded WebView. Android only: check `Platform.OS` before mounting. */
export const ArtifactWebView = registerView("AppWebView", () => new WebView(), {
  ...viewPropsSetters,
  html: (view, value) => {
    view.html = value ?? "";
  },
  url: (view, value) => {
    view.url = value ?? "";
  },
  javaScriptEnabled: (view, value) => {
    view.javaScriptEnabled = value ?? true;
  },
  linkHandling: (view, value) => {
    view.linkHandling = value ?? "external";
  },
});
