import { useEffect, useMemo } from "react";
import { createListDataSource, List, Text, View } from "nitro-ui-renderer";
import type { ListRenderers } from "nitro-ui-renderer";
import { colors, space, typography } from "./theme";

type Rows = { line: { number: number; text: string } };

/** Numbered source lines in a virtualized list. Shared by file and artifact viewers. */
export function CodeList({ text, bottom = 0 }: { text: string; bottom?: number }) {
  const lines = useMemo(() => text.split("\n"), [text]);
  const dataSource = useMemo(
    () => createListDataSource<Rows>({ isContentEqualByType: { line: (a, b) => a.data.text === b.data.text } }),
    [],
  );
  useEffect(() => () => dataSource.release(), [dataSource]);
  useEffect(() => {
    dataSource.replaceData(
      lines.map((line, index) => ({
        key: String(index),
        type: "line" as const,
        data: { number: index + 1, text: line },
      })),
    );
  }, [dataSource, lines]);

  const gutter = String(lines.length).length;
  const renderers = useMemo<ListRenderers<Rows>>(
    () => ({
      line: ({ item }) => (
        <View layout={{ flexDirection: "row", paddingHorizontal: space.md, gap: space.md }}>
          <Text {...typography.code} color={colors.textFaint}>
            {String(item.data.number).padStart(gutter, " ")}
          </Text>
          <Text {...typography.code} color={colors.codeText} layout={{ flex: 1 }}>
            {item.data.text || " "}
          </Text>
        </View>
      ),
    }),
    [gutter],
  );

  return (
    <List
      dataSource={dataSource}
      renderers={renderers}
      contentPadding={{ top: space.sm, bottom }}
      layout={{ flex: 1 }}
    />
  );
}
