import type { Meta } from "@storybook/react-vite";
import { fixtureStories } from "#/storybook/fixtureStories";
import MessageBlockToolCall from "./MessageBlockToolCall";
import { messageBlockToolCallFixtures } from "./MessageBlockToolCall.fixtures";

export default {
  title: "Message/MessageBlockToolCall",
  component: MessageBlockToolCall,
} satisfies Meta<typeof MessageBlockToolCall>;

// Rendered the way it appears inside an expanded activity run.
const stories = fixtureStories(MessageBlockToolCall, messageBlockToolCallFixtures, {
  frame: (node) => (
    <div className="max-w-3xl pl-11">
      <div className="ms-1 border-s border-border ps-3">{node}</div>
    </div>
  ),
});
export const Ideal = stories.ideal;
export const Collapsed = stories.collapsed;
export const Running = stories.running;
export const HugeResponse = stories.hugeResponse;
export const UnbreakableResponse = stories.unbreakableResponse;
export const HugeParams = stories.hugeParams;
export const NestedParams = stories.nestedParams;
export const NonJsonParams = stories.nonJsonParams;
export const NoParamsNoResponse = stories.noParamsNoResponse;
export const ErrorStackTrace = stories.errorStackTrace;
export const ErrorWithoutResponse = stories.errorWithoutResponse;
export const DeniedPermission = stories.deniedPermission;
export const AnsiEscapes = stories.ansiEscapes;
export const DiffEdit = stories.diffEdit;
export const McpServerTool = stories.mcpServerTool;
export const ImagePreviews = stories.imagePreviews;
export const SubagentTasks = stories.subagentTasks;
export const WindowsPath = stories.windowsPath;
export const LongCommand = stories.longCommand;
export const UnicodeAndRtl = stories.unicodeAndRtl;
export const MultilineResponse = stories.multilineResponse;
export const Playground = stories.playground;
export const AllCases = stories.allCases;
