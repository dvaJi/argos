import { useEffect, useMemo, useRef, useState } from "react";
import { Platform } from "nitro-ui-core";
import { Text, View, useSafeAreaInsets } from "nitro-ui-renderer";
import { buildArtifactPreview, hasArtifactPreview } from "../../lib/artifacts";
import type { Artifact } from "../../lib/artifacts";
import { copyText } from "../../lib/device";
import { CodeList } from "../../ui/CodeList";
import { MarkdownBlocks } from "../../ui/MarkdownBlocks";
import { Pill } from "../../ui/ScreenHeader";
import { colors, space, typography } from "../../ui/theme";
import { ViewerToolbar } from "../viewer/ViewerToolbar";
import type { ViewMode } from "../viewer/ViewerToolbar";
import { WebPreview } from "../viewer/WebPreview";

const MAX_SOURCE_CHARS = 200_000;
const MAX_PREVIEW_CHARS = 1_000_000;

/** One artifact: Preview/Source, Copy, and the rendered body. */
export function ArtifactDetail({ artifact, onBackToList }: { artifact: Artifact; onBackToList: () => void }) {
  const insets = useSafeAreaInsets();
  // The native WebView is Android-only; Markdown previews natively everywhere.
  const canPreview =
    hasArtifactPreview(artifact.type) && (artifact.type === "text/markdown" || Platform.OS === "android");
  const [mode, setMode] = useState<ViewMode>(canPreview ? "preview" : "source");
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (copyTimer.current) {
        clearTimeout(copyTimer.current);
      }
    },
    [],
  );

  const preview = useMemo(() => (mode === "preview" ? buildArtifactPreview(artifact) : null), [artifact, mode]);
  const source = artifact.content.slice(0, MAX_SOURCE_CHARS);
  const sourceCut = artifact.content.length > MAX_SOURCE_CHARS;
  const previewTooLarge = artifact.content.length > MAX_PREVIEW_CHARS;

  const copy = () => {
    copyText(artifact.content);
    setCopied(true);
    if (copyTimer.current) {
      clearTimeout(copyTimer.current);
    }
    copyTimer.current = setTimeout(() => setCopied(false), 1500);
  };

  return (
    <View layout={{ flex: 1 }}>
      <ViewerToolbar mode={mode} onChange={setMode} previewAvailable={canPreview}>
        <Pill label={copied ? "Copied" : "Copy"} onPress={copy} />
        <Pill label="All artifacts" onPress={onBackToList} />
      </ViewerToolbar>

      {artifact.loading ? (
        <Text
          {...typography.footnote}
          color={colors.attention}
          layout={{ paddingHorizontal: space.lg, paddingBottom: space.sm }}
        >
          Still generating…
        </Text>
      ) : null}

      {mode === "preview" ? (
        artifact.type === "text/markdown" ? (
          <MarkdownBlocks text={artifact.content} bottom={insets.bottom + space.lg} />
        ) : previewTooLarge ? (
          <Text {...typography.callout} color={colors.textMuted} textAlign="center" layout={{ padding: space.xl }}>
            This artifact is too large to preview. Switch to Source.
          </Text>
        ) : preview ? (
          <View layout={{ flex: 1, paddingBottom: insets.bottom }}>
            <WebPreview html={preview.html} javaScriptEnabled={preview.javaScriptEnabled} linkHandling="external" />
          </View>
        ) : (
          <Text {...typography.callout} color={colors.textMuted} textAlign="center" layout={{ padding: space.xl }}>
            No preview is available for this artifact.
          </Text>
        )
      ) : (
        <View layout={{ flex: 1, paddingBottom: insets.bottom }}>
          <CodeList text={source} bottom={space.lg} />
          {sourceCut ? (
            <Text
              {...typography.footnote}
              color={colors.textFaint}
              layout={{ paddingHorizontal: space.lg, paddingVertical: space.sm }}
            >
              Showing the first 200 KB.
            </Text>
          ) : null}
        </View>
      )}
    </View>
  );
}
