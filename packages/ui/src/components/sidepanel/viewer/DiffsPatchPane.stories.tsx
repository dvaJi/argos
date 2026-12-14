import type { Meta } from "@storybook/react-vite";
import { fixtureStories } from "#/storybook/fixtureStories";
import { DiffsPatchPane } from "./DiffsPatchPane";
import { diffsPatchPaneFixtures } from "./DiffsPatchPane.fixtures";

export default {
  title: "Sidepanel/DiffsPatchPane",
  component: DiffsPatchPane,
} satisfies Meta<typeof DiffsPatchPane>;

// The pane scrolls inside the side panel, so it needs a fixed height.
const stories = fixtureStories(DiffsPatchPane, diffsPatchPaneFixtures, {
  frame: (node) => <div className="h-96 w-full max-w-2xl border">{node}</div>,
});
export const Ideal = stories.ideal;
export const HugeNewFiles = stories.hugeNewFiles;
export const ManyFiles = stories.manyFiles;
export const LongLine = stories.longLine;
export const Unicode = stories.unicode;
export const Split = stories.split;
export const BinaryOnly = stories.binaryOnly;
export const Empty = stories.empty;
export const Playground = stories.playground;
export const AllCases = stories.allCases;
