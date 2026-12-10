import type { Meta } from "@storybook/react-vite";
import { fixtureStories } from "#/storybook/fixtureStories";
import { MessageActivityRun } from "./MessageActivityRun";
import { messageActivityRunFixtures } from "./MessageActivityRun.fixtures";

export default {
  title: "Message/MessageActivityRun",
  component: MessageActivityRun,
} satisfies Meta<typeof MessageActivityRun>;

// Rendered at chat-column width, indented like message content.
const stories = fixtureStories(MessageActivityRun, messageActivityRunFixtures, {
  frame: (node) => <div className="max-w-3xl pl-11">{node}</div>,
});
export const Ideal = stories.ideal;
export const InFlight = stories.inFlight;
export const Thinking = stories.thinking;
export const SingleEdit = stories.singleEdit;
export const EveryKind = stories.everyKind;
export const FailedCommand = stories.failedCommand;
export const DeniedCall = stories.deniedCall;
export const LongCommandInFlight = stories.longCommandInFlight;
export const HugeCounts = stories.hugeCounts;
export const WindowsPath = stories.windowsPath;
export const UnicodeFile = stories.unicodeFile;
export const Playground = stories.playground;
export const AllCases = stories.allCases;
