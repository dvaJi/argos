import type { Meta } from "@storybook/react-vite";
import { fixtureStories } from "#/storybook/fixtureStories";
import ChatAttachmentItem from "./ChatAttachmentItem";
import { chatAttachmentItemFixtures } from "./ChatAttachmentItem.fixtures";

export default {
  title: "Chat/ChatAttachmentItem",
  component: ChatAttachmentItem,
} satisfies Meta<typeof ChatAttachmentItem>;

// Block wrapper so the inline chip keeps its natural width inside flex columns.
const stories = fixtureStories(ChatAttachmentItem, chatAttachmentItemFixtures, {
  frame: (node) => <div>{node}</div>,
});
export const Ideal = stories.ideal;
export const Document = stories.document;
export const NotRemovable = stories.notRemovable;
export const LongName = stories.longName;
export const UnbreakableName = stories.unbreakableName;
export const BrokenImage = stories.brokenImage;
export const UnicodeName = stories.unicodeName;
export const UnknownType = stories.unknownType;
export const Playground = stories.playground;
export const AllCases = stories.allCases;
