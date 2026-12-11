import type * as schema from "@agentclientprotocol/sdk/unstable";
import type { ChatMessage } from "@argos/shared/presenter";
import type { SendMessageInput } from "@argos/shared/types/agent-interface";

interface FormatOptions {
  promptCapabilities?: schema.PromptCapabilities;
  includeSystemPrompt?: boolean;
}

interface FormatResult {
  blocks: Array<schema.ContentBlock>;
  includedSystemPrompt: boolean;
}

type NormalizedContent =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string; uri?: string; name?: string }
  | { type: "audio"; data: string; mimeType: string }
  | { type: "resource_link"; uri: string; name?: string; mimeType?: string }
  | { type: "resource"; uri: string; text: string; mimeType?: string };

const DATA_URL_PATTERN = /^data:([^;,]+);base64,(.*)$/s;

function parseDataUrl(value: string): { mimeType: string; data: string } | null {
  const match = DATA_URL_PATTERN.exec(value);
  if (!match) {
    return null;
  }
  return {
    mimeType: match[1],
    data: match[2],
  };
}

export class AcpMessageFormatter {
  format(messages: Array<ChatMessage>, options: FormatOptions = {}): FormatResult {
    const blocks: Array<schema.ContentBlock> = [];
    const systemPrompt = options.includeSystemPrompt ? this.extractSystemPrompt(messages) : null;
    if (systemPrompt) {
      blocks.push({
        type: "text",
        text: `System instructions:\n${systemPrompt}`,
      });
    }

    const userMessage = this.findLastUserMessage(messages);
    if (userMessage) {
      this.normalizeContent(userMessage).forEach((item) => {
        blocks.push(this.toContentBlock(item, options.promptCapabilities));
      });
    }

    if (!blocks.length) {
      blocks.push({ type: "text", text: "" });
    }

    return {
      blocks,
      includedSystemPrompt: Boolean(systemPrompt),
    };
  }

  private findLastUserMessage(messages: Array<ChatMessage>): ChatMessage | null {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      if (messages[index]?.role === "user") {
        return messages[index];
      }
    }
    return null;
  }

  private extractSystemPrompt(messages: Array<ChatMessage>): string | null {
    const systemMessage = messages.find((message) => message.role === "system");
    if (!systemMessage) {
      return null;
    }

    const text = this.normalizeContent(systemMessage)
      .filter((item): item is Extract<NormalizedContent, { type: "text" }> => item.type === "text")
      .map((item) => item.text.trim())
      .filter(Boolean)
      .join("\n");

    return text || null;
  }

  private normalizeContent(message: ChatMessage): Array<NormalizedContent> {
    const normalized: Array<NormalizedContent> = [];
    const content = message.content as unknown;

    if (typeof content === "string") {
      if (content.trim().length > 0) {
        normalized.push({ type: "text", text: content });
      }
      return normalized;
    }

    if (!Array.isArray(content)) {
      return normalized;
    }

    content.forEach((rawPart) => {
      const part = rawPart as Record<string, unknown>;
      const type = typeof part.type === "string" ? part.type : undefined;

      if ((type === "text" || type === "input_text") && typeof part.text === "string") {
        normalized.push({ type: "text", text: part.text });
        return;
      }

      if (type === "image_url" || type === "input_image") {
        const url = this.extractImageUrl(part);
        if (!url) {
          return;
        }
        const image = parseDataUrl(url);
        if (image) {
          normalized.push({ type: "image", data: image.data, mimeType: image.mimeType, uri: url });
        } else {
          normalized.push({ type: "resource_link", uri: url, name: "image" });
        }
        return;
      }

      if (type === "input_audio" || type === "audio") {
        const data = typeof part.data === "string" ? part.data : undefined;
        const mimeType =
          typeof part.mimeType === "string"
            ? part.mimeType
            : typeof part.mime_type === "string"
              ? part.mime_type
              : "audio/mpeg";
        if (data) {
          normalized.push({ type: "audio", data, mimeType });
        }
        return;
      }

      if (type === "resource_link" && typeof part.uri === "string") {
        normalized.push({
          type: "resource_link",
          uri: part.uri,
          name: typeof part.name === "string" ? part.name : undefined,
          mimeType: typeof part.mimeType === "string" ? part.mimeType : undefined,
        });
        return;
      }

      if (typeof part.text === "string") {
        normalized.push({ type: "text", text: part.text });
      }
    });

    return normalized;
  }

  private extractImageUrl(part: Record<string, unknown>): string | undefined {
    const imageUrl = part.image_url as { url?: unknown } | undefined;
    const source = part.source as { data?: unknown; url?: unknown } | undefined;
    const candidates = [imageUrl?.url, source?.data, source?.url, part.data, part.url, part.uri];
    return candidates.find((candidate): candidate is string => {
      return typeof candidate === "string" && candidate.trim().length > 0;
    });
  }

  private toContentBlock(item: NormalizedContent, capabilities?: schema.PromptCapabilities): schema.ContentBlock {
    switch (item.type) {
      case "text":
        return { type: "text", text: item.text };
      case "image":
        if (capabilities?.image) {
          return {
            type: "image",
            data: item.data,
            mimeType: item.mimeType,
            ...(item.uri && { uri: item.uri }),
          };
        }
        return item.uri
          ? { type: "resource_link", uri: item.uri, name: item.name ?? "image", mimeType: item.mimeType }
          : { type: "text", text: `[image ${item.mimeType}]` };
      case "audio":
        if (capabilities?.audio) {
          return { type: "audio", data: item.data, mimeType: item.mimeType };
        }
        return { type: "text", text: `[audio ${item.mimeType}]` };
      case "resource":
        if (capabilities?.embeddedContext) {
          return {
            type: "resource",
            resource: {
              uri: item.uri,
              text: item.text,
              ...(item.mimeType && { mimeType: item.mimeType }),
            },
          };
        }
        return { type: "text", text: item.text };
      case "resource_link":
        return {
          type: "resource_link",
          uri: item.uri,
          name: item.name ?? item.uri,
          ...(item.mimeType && { mimeType: item.mimeType }),
        };
    }
  }

  /**
   * Map a single-turn user input (text + files) into ACP `ContentBlock`s,
   * gated by the agent's `promptCapabilities`. Files whose type the agent
   * cannot accept (image/audio) degrade to a text reference so the turn
   * still works without unsupported multimodal content. This intentionally
   * sends only the current turn — conversation history is owned by the agent.
   */
  static mapInput(input: SendMessageInput, capabilities?: schema.PromptCapabilities): Array<schema.ContentBlock> {
    const normalized: Array<NormalizedContent> = [];
    const text = typeof input.text === "string" && input.text.trim().length > 0 ? input.text.trim() : "";
    if (text) {
      normalized.push({ type: "text", text });
    }

    (input.files ?? []).forEach((file: NonNullable<SendMessageInput["files"]>[number]) => {
      const mimeType =
        file.mimeType ?? (file.metadata?.fileDescription ? undefined : file.type) ?? "application/octet-stream";
      const isImage = typeof mimeType === "string" && mimeType.startsWith("image/");
      const isAudio = typeof mimeType === "string" && mimeType.startsWith("audio/");

      if (isImage) {
        const content = typeof file.content === "string" ? file.content : "";
        const parsed = parseDataUrl(content);
        normalized.push({
          type: "image",
          data: parsed?.data ?? content,
          mimeType: parsed?.mimeType ?? mimeType,
          name: file.name,
          ...(file.path && { uri: file.path }),
        });
        return;
      }
      if (isAudio) {
        const content = typeof file.content === "string" ? file.content : "";
        const parsed = parseDataUrl(content);
        normalized.push({
          type: "audio",
          data: parsed?.data ?? content,
          mimeType: parsed?.mimeType ?? mimeType,
        });
        return;
      }

      normalized.push({
        type: "resource_link",
        uri: file.path || file.name || "unknown",
        name: file.name,
        ...(typeof mimeType === "string" && { mimeType }),
      });
    });

    if (!normalized.length) {
      normalized.push({ type: "text", text: "" });
    }

    const formatter = new AcpMessageFormatter();
    return normalized.map((item) => formatter.toContentBlock(item, capabilities));
  }
}
