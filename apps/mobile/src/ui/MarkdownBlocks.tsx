import { useEffect, useMemo } from "react";
import { createListDataSource, List, View } from "nitro-ui-renderer";
import type { ListRenderers } from "nitro-ui-renderer";
import { splitBlocks } from "../lib/markdown";
import { Markdown } from "./Markdown";
import { space } from "./theme";

type Rows = { block: { text: string } };

/** Rendered Markdown in a virtualized list of blocks, so long documents stay smooth. */
export function MarkdownBlocks({ text, bottom = 0 }: { text: string; bottom?: number }) {
  const blocks = useMemo(() => splitBlocks(text), [text]);
  const dataSource = useMemo(
    () => createListDataSource<Rows>({ isContentEqualByType: { block: (a, b) => a.data.text === b.data.text } }),
    [],
  );
  useEffect(() => () => dataSource.release(), [dataSource]);
  useEffect(() => {
    dataSource.replaceData(
      blocks.map((block, index) => ({ key: String(index), type: "block" as const, data: { text: block } })),
    );
  }, [dataSource, blocks]);

  const renderers = useMemo<ListRenderers<Rows>>(
    () => ({
      block: ({ item }) => (
        <View layout={{ paddingHorizontal: space.lg, paddingBottom: space.md }}>
          <Markdown text={item.data.text} />
        </View>
      ),
    }),
    [],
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
