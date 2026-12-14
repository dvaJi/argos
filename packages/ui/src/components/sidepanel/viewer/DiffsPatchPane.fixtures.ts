import type { ComponentProps } from "react";
import { edge } from "#/storybook/edgeCases";
import type { DiffsPatchPane } from "./DiffsPatchPane";

type Props = ComponentProps<typeof DiffsPatchPane>;

const newFile = (name: string, lines: Array<string>) =>
  [
    `diff --git a/${name} b/${name}`,
    "new file mode 100644",
    "index 0000000..1b2c3d4",
    "--- /dev/null",
    `+++ b/${name}`,
    `@@ -0,0 +1,${lines.length} @@`,
    ...lines.map((line) => `+${line}`),
    "",
  ].join("\n");

const modifiedFile = `diff --git a/src/price.ts b/src/price.ts
index 3f1c2aa..9b7d410 100644
--- a/src/price.ts
+++ b/src/price.ts
@@ -1,6 +1,7 @@
 export function formatPrice(cents: number) {
-  return "$" + cents / 100;
+  const amount = (cents / 100).toFixed(2);
+  return \`$\${amount}\`;
 }
 
 export const FREE_SHIPPING_CENTS = 5000;
 
`;

const csvRows = (count: number) =>
  Array.from({ length: count }, (_, index) => `"/en/page/${index}",${(index * 7) % 9999},${index % 100}`);

export const diffsPatchPaneFixtures = {
  ideal: { patch: modifiedFile + newFile("src/currency.ts", ['export const CURRENCY = "USD";']) },
  // 400,000 lines: drawing them all froze the app for over a minute.
  hugeNewFiles: {
    patch: Array.from({ length: 10 }, (_, index) => newFile(`data/export-${index}.csv`, csvRows(40_000))).join(""),
  },
  manyFiles: {
    patch: Array.from({ length: 600 }, (_, index) =>
      newFile(`src/icons/icon-${index}.ts`, [`export const id = ${index};`]),
    ).join(""),
  },
  longLine: { patch: newFile("dist/bundle.js", [edge.longText(20_000)]) },
  unicode: { patch: newFile("docs/saludo.md", [edge.rtl, edge.emojiAndCjk]) },
  split: { patch: modifiedFile, diffStyle: "split" },
  binaryOnly: {
    patch:
      "diff --git a/logo.png b/logo.png\nindex 3f1c2aa..9b7d410 100644\nBinary files a/logo.png and b/logo.png differ\n",
  },
  empty: { patch: "" },
} satisfies Record<string, Props>;
