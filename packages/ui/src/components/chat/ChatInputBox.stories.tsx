import type { Meta } from "@storybook/react-vite";
import { fixtureStories } from "#/storybook/fixtureStories";
import ChatInputBox from "./ChatInputBox";
import { chatInputBoxFixtures } from "./ChatInputBox.fixtures";

export default {
  title: "Chat/ChatInputBox",
  component: ChatInputBox,
  // Footer slots are ReactNodes; editing them as JSON in Controls is useless.
  argTypes: { footerLeft: { control: false }, toolbar: { control: false } },
} satisfies Meta<typeof ChatInputBox>;

const stories = fixtureStories(ChatInputBox, chatInputBoxFixtures);
export const Ideal = stories.ideal;
export const Empty = stories.empty;
export const Text2000 = stories.text2000;
export const Text20000 = stories.text20000;
export const UnbreakableText = stories.unbreakableText;
export const LongUrl = stories.longUrl;
export const ManyBlankLines = stories.manyBlankLines;
export const Rtl = stories.rtl;
export const ManyAttachments = stories.manyAttachments;
export const LongAttachmentNames = stories.longAttachmentNames;
export const BrokenImage = stories.brokenImage;
export const Narrow = stories.narrow;
export const NoFooter = stories.noFooter;
export const Playground = stories.playground;
export const AllCases = stories.allCases;
