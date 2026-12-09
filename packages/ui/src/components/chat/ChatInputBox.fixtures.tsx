import type { ComponentProps } from "react";
import { Icon } from "@iconify/react";
import type { MessageFile } from "@argos/shared/types/agent-interface";
import { edge } from "#/storybook/edgeCases";
import type ChatInputBox from "./ChatInputBox";

type Props = ComponentProps<typeof ChatInputBox>;

// Stand-ins for the real footer (model/effort pickers need live provider
// data); same sizes and spacing so the composer layout matches the app.
const FooterLeft = () => (
  <div className="flex items-center gap-1 text-xs text-muted-foreground">
    <span className="flex size-7 items-center justify-center rounded-md hover:bg-accent">
      <Icon icon="lucide:plus" className="size-4" />
    </span>
    <span className="flex items-center gap-1.5 rounded-md px-2 py-1 hover:bg-accent">
      <Icon icon="lucide:box" className="size-3.5" /> DeepSeek V4.1 Flash
      <Icon icon="lucide:chevron-down" className="size-3" />
    </span>
    <span className="flex items-center gap-1.5 rounded-md px-2 py-1 hover:bg-accent">
      <Icon icon="lucide:brain" className="size-3.5" /> Max
      <Icon icon="lucide:chevron-down" className="size-3" />
    </span>
  </div>
);
const SendButton = () => (
  <span className="flex size-7 items-center justify-center rounded-full bg-primary text-primary-foreground">
    <Icon icon="lucide:arrow-up" className="size-4" />
  </span>
);

const image = (name: string, thumbnail: string = edge.sampleImageUrl): MessageFile =>
  ({ name, path: `/tmp/${name}`, mimeType: "image/png", thumbnail }) as MessageFile;

const base: Props = {
  placeholder: "Ask anything, @ to mention files, / for commands",
  maxWidthClass: "max-w-3xl",
  footerLeft: <FooterLeft />,
  toolbar: <SendButton />,
};

export const chatInputBoxFixtures = {
  ideal: {
    ...base,
    modelValue: "Update the docs and the dashboard so users can find the new MCP endpoint.",
    files: [image("image.png")],
  },
  empty: { ...base, modelValue: "" },
  text2000: { ...base, modelValue: edge.longText(2000) },
  text20000: { ...base, modelValue: edge.longText(20_000) },
  unbreakableText: { ...base, modelValue: edge.unbreakable },
  longUrl: { ...base, modelValue: `Check this: ${edge.longUrl}` },
  manyBlankLines: { ...base, modelValue: edge.multiline },
  rtl: { ...base, modelValue: edge.rtl },
  manyAttachments: {
    ...base,
    modelValue: "Compare these screenshots",
    files: Array.from({ length: 12 }, (_, i) => image(`screenshot-${i + 1}.png`)),
  },
  longAttachmentNames: {
    ...base,
    modelValue: "",
    files: [image(edge.longFileName), image(edge.unbreakable), image(edge.emojiAndCjk)],
  },
  brokenImage: { ...base, modelValue: "What is in this image?", files: [image("missing.png", edge.brokenImageUrl)] },
  narrow: { ...base, maxWidthClass: "max-w-xs", modelValue: "Narrow window", files: [image("image.png")] },
  noFooter: {
    placeholder: base.placeholder,
    maxWidthClass: base.maxWidthClass,
    modelValue: "Composer without a footer",
  },
} satisfies Record<string, Props>;
