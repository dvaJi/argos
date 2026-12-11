import { Platform } from "nitro-ui-core";
import { Text } from "nitro-ui-renderer";
import { ArtifactWebView } from "app-webview";
import { colors, space, typography } from "../../ui/theme";

/**
 * The native WebView, with a readable fallback on iOS (the module is Android-only).
 * Future Browser/Files sections can pass `url` and keep links in-app.
 */
export function WebPreview({
  html = "",
  url = "",
  javaScriptEnabled = true,
  linkHandling = "external",
}: {
  html?: string;
  url?: string;
  javaScriptEnabled?: boolean;
  linkHandling?: "external" | "internal";
}) {
  if (Platform.OS !== "android") {
    return (
      <Text {...typography.callout} color={colors.textMuted} layout={{ padding: space.lg }}>
        Preview is Android-only. Switch to Source.
      </Text>
    );
  }
  return (
    <ArtifactWebView
      html={html}
      url={url}
      javaScriptEnabled={javaScriptEnabled}
      linkHandling={linkHandling}
      layout={{ flex: 1 }}
    />
  );
}
