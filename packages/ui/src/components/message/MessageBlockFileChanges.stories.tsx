import type { Meta } from "@storybook/react-vite";
import { fixtureStories } from "#/storybook/fixtureStories";
import { MessageBlockFileChanges } from "./MessageBlockFileChanges";
import { messageBlockFileChangesFixtures } from "./MessageBlockFileChanges.fixtures";

export default {
  title: "Message/MessageBlockFileChanges",
  component: MessageBlockFileChanges,
} satisfies Meta<typeof MessageBlockFileChanges>;

// Rendered at chat-column width, like in a thread.
const stories = fixtureStories(MessageBlockFileChanges, messageBlockFileChangesFixtures, {
  frame: (node) => <div className="max-w-3xl">{node}</div>,
});
export const Ideal = stories.ideal;
export const SingleFile = stories.singleFile;
export const CollapsedLarge = stories.collapsedLarge;
export const DeepPaths = stories.deepPaths;
export const LongFileNames = stories.longFileNames;
export const HugeCounts = stories.hugeCounts;
export const UnknownStats = stories.unknownStats;
export const WindowsPaths = stories.windowsPaths;
export const UnicodeNames = stories.unicodeNames;
export const Playground = stories.playground;
export const AllCases = stories.allCases;
