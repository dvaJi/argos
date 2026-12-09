import type { ComponentProps } from "react";
import { edge } from "#/storybook/edgeCases";
import type { MessageBlockFileChanges } from "./MessageBlockFileChanges";

type Props = ComponentProps<typeof MessageBlockFileChanges>;
type ChangedFile = { path: string; additions: number | null; deletions: number | null };

const withFiles = (files: Array<ChangedFile>): Props => ({
  messageId: "message-1",
  threadId: "thread-1",
  block: { type: "file_changes", status: "success", timestamp: 0, file_changes: { files } },
});

export const messageBlockFileChangesFixtures = {
  ideal: withFiles([
    { path: "apps/api/src/http/x402.ts", additions: 3, deletions: 1 },
    { path: "apps/api/src/routes/mcp.probe.test.ts", additions: 52, deletions: 0 },
    { path: "apps/api/src/routes/mcp.test.ts", additions: 162, deletions: 13 },
    { path: "apps/api/src/routes/mcp.ts", additions: 243, deletions: 0 },
    { path: "apps/api/src/index.ts", additions: 2, deletions: 0 },
  ]),
  singleFile: withFiles([{ path: "README.md", additions: 4, deletions: 2 }]),
  // >5 files or >200 lines starts collapsed.
  collapsedLarge: withFiles(
    Array.from({ length: 24 }, (_, i) => ({
      path: `packages/ui/src/components/part-${i}.tsx`,
      additions: 40,
      deletions: 12,
    })),
  ),
  deepPaths: withFiles([
    { path: edge.longPath, additions: 10, deletions: 3 },
    { path: edge.longPath.replace("index", "helpers"), additions: 1, deletions: 1 },
  ]),
  longFileNames: withFiles([
    { path: `src/${edge.longFileName}`, additions: 12, deletions: 0 },
    { path: `src/${edge.unbreakable}.ts`, additions: 1, deletions: 0 },
  ]),
  hugeCounts: withFiles([
    { path: "bun.lock", additions: edge.hugeNumber, deletions: 98_765 },
    { path: "dist/bundle.js", additions: 12_345, deletions: 1_500_000 },
  ]),
  unknownStats: withFiles([
    { path: "assets/logo.png", additions: null, deletions: null },
    { path: "src/app.ts", additions: 5, deletions: 0 },
  ]),
  windowsPaths: withFiles([
    { path: String.raw`apps\desktop\src\main\index.ts`, additions: 7, deletions: 2 },
    { path: String.raw`apps\desktop\src\preload\bridge.ts`, additions: 3, deletions: 3 },
  ]),
  unicodeNames: withFiles([{ path: `docs/${edge.emojiAndCjk}`, additions: 9, deletions: 0 }]),
} satisfies Record<string, Props>;
