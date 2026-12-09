import type { ComponentProps } from "react";
import type { MessageFile } from "@argos/shared/types/agent-interface";
import { edge } from "#/storybook/edgeCases";
import type ChatAttachmentItem from "./ChatAttachmentItem";

type Props = ComponentProps<typeof ChatAttachmentItem>;

const file = (name: string, mimeType: string, thumbnail?: string): MessageFile =>
  ({ name, path: `/tmp/${name}`, mimeType, thumbnail }) as MessageFile;

export const chatAttachmentItemFixtures = {
  ideal: { file: file("screenshot.png", "image/png", edge.sampleImageUrl), removable: true },
  document: { file: file("report.pdf", "application/pdf"), removable: true },
  notRemovable: { file: file("notes.md", "text/markdown") },
  longName: { file: file(edge.longFileName, "image/png", edge.sampleImageUrl), removable: true },
  unbreakableName: { file: file(edge.unbreakable, "text/plain"), removable: true },
  brokenImage: { file: file("missing.png", "image/png", edge.brokenImageUrl), removable: true },
  unicodeName: { file: file(edge.emojiAndCjk, "application/pdf"), removable: true },
  unknownType: { file: file("blob", ""), removable: true },
} satisfies Record<string, Props>;
