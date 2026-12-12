import { useMemo } from "react";
import { Linking } from "nitro-links";
import { Platform } from "nitro-ui-core";
import { Text, View } from "nitro-ui-renderer";
import { RichTextView } from "app-richtext";
import { parseMarkdown, spansToText } from "../lib/markdown";
import type { Block, Span, TableAlign } from "../lib/markdown";
import { colors, proseHeadings, radius, space, typography } from "./theme";
import type { TextStyle } from "./theme";

// Inline styling needs the app's native RichText view, which exists on Android only.
// iOS shows the same block structure with plain text runs.
const SUPPORTS_RICH_TEXT = Platform.OS === "android";

function openLink(url: string) {
  Linking.openURL(url).catch((error: unknown) => console.warn("[markdown] openLink failed", error));
}

type InlineProps = {
  spans: Array<Span>;
  /** Size and line height; defaults to `typography.prose`. */
  textStyle?: TextStyle;
  bold?: boolean;
  color?: string;
};

export function InlineText({ spans, textStyle = typography.prose, bold = false, color = colors.text }: InlineProps) {
  if (!SUPPORTS_RICH_TEXT) {
    return (
      <Text
        fontSize={textStyle.fontSize}
        lineHeight={textStyle.lineHeight}
        fontWeight={bold ? "semibold" : "regular"}
        color={color}
      >
        {spansToText(spans)}
      </Text>
    );
  }
  return (
    <RichTextView
      spans={spans}
      fontSize={textStyle.fontSize}
      lineHeight={textStyle.lineHeight}
      bold={bold}
      color={color}
      linkColor={colors.link}
      codeColor={colors.codeText}
      codeBackground={colors.codeInline}
      onLinkPress={openLink}
    />
  );
}

/** Renders a markdown document. Parsing is memoized per text, so streamed rows only re-parse when they change. */
export function Markdown({ text, color = colors.text }: { text: string; color?: string }) {
  const blocks = useMemo(() => parseMarkdown(text), [text]);
  return <BlockList blocks={blocks} color={color} />;
}

function BlockList({ blocks, color }: { blocks: Array<Block>; color: string }) {
  return (
    <View layout={{ gap: space.md }}>
      {blocks.map((block, index) => (
        <BlockView key={index} block={block} color={color} />
      ))}
    </View>
  );
}

function BlockView({ block, color }: { block: Block; color: string }) {
  switch (block.type) {
    case "heading": {
      return (
        <View layout={{ marginTop: block.level <= 2 ? space.xs : 0 }}>
          <InlineText spans={block.spans} textStyle={proseHeadings[block.level - 1]} bold color={color} />
        </View>
      );
    }
    case "paragraph":
      return <InlineText spans={block.spans} color={color} />;
    case "list":
      return (
        <View layout={{ gap: space.xs }}>
          {block.items.map((item, index) => {
            const marker =
              item.checked === true
                ? "☑"
                : item.checked === false
                  ? "☐"
                  : block.ordered
                    ? `${block.start + index}.`
                    : "•";
            return (
              <View key={index} layout={{ flexDirection: "row", paddingLeft: item.depth * 18, gap: space.sm }}>
                <Text {...typography.prose} color={colors.textMuted} layout={{ minWidth: 16 }}>
                  {marker}
                </Text>
                <View layout={{ flex: 1 }}>
                  <InlineText spans={item.spans} color={color} />
                </View>
              </View>
            );
          })}
        </View>
      );
    case "code":
      return (
        <View
          layout={{ paddingHorizontal: space.md, paddingVertical: space.sm, gap: space.xs }}
          style={{ cornerRadius: radius.sm, background: colors.codeBlock }}
        >
          {block.lang ? (
            <Text {...typography.caption} color={colors.textFaint}>
              {block.lang}
            </Text>
          ) : null}
          <CodeText text={block.text} />
        </View>
      );
    case "quote":
      return (
        <View layout={{ flexDirection: "row", gap: space.md }}>
          <View layout={{ width: 3 }} style={{ cornerRadius: radius.hairline, background: colors.border }} />
          <View layout={{ flex: 1 }}>
            <BlockList blocks={block.blocks} color={colors.textMuted} />
          </View>
        </View>
      );
    case "table":
      return <TableView header={block.header} align={block.align} rows={block.rows} color={color} />;
    case "rule":
      return <View layout={{ height: 1, marginVertical: space.xs }} style={{ background: colors.border }} />;
  }
}

function CodeText({ text }: { text: string }) {
  if (!SUPPORTS_RICH_TEXT) {
    return (
      <Text {...typography.code} color={colors.codeText}>
        {text}
      </Text>
    );
  }
  // One code-styled run: monospace, without the inline chip background (the block already has one).
  return (
    <RichTextView
      spans={[{ text, code: true }]}
      fontSize={typography.code.fontSize}
      lineHeight={typography.code.lineHeight}
      codeColor={colors.codeText}
      codeBackground="transparent"
    />
  );
}

function TableView({
  header,
  align,
  rows,
  color,
}: {
  header: Array<Array<Span>>;
  align: Array<TableAlign>;
  rows: Array<Array<Array<Span>>>;
  color: string;
}) {
  const columns = header.length;
  const renderRow = (cells: Array<Array<Span>>, key: string, isHeader: boolean) => (
    <View
      key={key}
      layout={{ flexDirection: "row", borderWidth: 0 }}
      style={{ background: isHeader ? colors.surfaceRaised : "transparent" }}
    >
      {Array.from({ length: columns }, (_, column) => (
        <View
          key={column}
          layout={{
            flex: 1,
            paddingHorizontal: space.sm,
            paddingVertical: 6,
            alignItems: align[column] === "right" ? "flex-end" : align[column] === "center" ? "center" : "flex-start",
          }}
        >
          <InlineText spans={cells[column] ?? []} textStyle={typography.subhead} bold={isHeader} color={color} />
        </View>
      ))}
    </View>
  );
  return (
    <View
      layout={{ borderWidth: 1, overflow: "hidden" }}
      style={{ cornerRadius: radius.sm, borderColor: colors.border }}
    >
      {renderRow(header, "header", true)}
      {rows.map((row, index) => renderRow(row, `row-${index}`, false))}
    </View>
  );
}
