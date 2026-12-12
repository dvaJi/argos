import { Android } from "nitro-core";
import type { View } from "nitro-ui-renderer/hybrids";

export * from "#nitro/WebView";

/** `external` hands http(s) links to the system browser; `internal` keeps them in the view. */
export type WebViewLinkHandling = "external" | "internal";

/**
 * An embedded Android WebView. Artifacts load inline HTML; a future browser
 * section can load a URL and keep navigation in-app. iOS is not implemented.
 */
@Android({ language: "kotlin", implementation: { className: "HybridWebView" } })
export declare class WebView extends View {
  public constructor();
  /** Inline HTML document. Takes precedence over `url`. */
  html: string;
  /** Page URL, used when `html` is empty. */
  url: string;
  javaScriptEnabled: boolean;
  linkHandling: WebViewLinkHandling;
  /**
   * Gives the page `window.ArgosBridge.postMessage(text)`, which calls `onMessage`.
   * Only for the app's own pages: never set it for untrusted HTML such as artifacts.
   */
  messaging: boolean;
  onMessage?: (message: string) => void;
  /** A plain-key keyboard: no suggestions or autocorrect, as terminals need. */
  rawKeyboard: boolean;
  /** Calls `window.argosReceive(message)` in the page, when it defines one. */
  postMessage(message: string): void;
}
