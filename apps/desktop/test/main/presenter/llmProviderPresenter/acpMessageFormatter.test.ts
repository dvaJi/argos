import { describe, expect, it } from "vitest";
import { AcpMessageFormatter } from "@argos/acp-runtime";
import type { ChatMessage } from "@argos/shared/presenter";

describe("AcpMessageFormatter", () => {
  it("formats only the latest user message by default", () => {
    const formatter = new AcpMessageFormatter();
    const result = formatter.format([
      { role: "user", content: "first question" },
      { role: "assistant", content: "first answer" },
      { role: "user", content: "second question" },
    ] as ChatMessage[]);

    expect(result.blocks).toEqual([{ type: "text", text: "second question" }]);
    expect(result.includedSystemPrompt).toBe(false);
  });

  it("includes system prompt only when requested", () => {
    const formatter = new AcpMessageFormatter();
    const messages = [
      { role: "system", content: "Be precise." },
      { role: "user", content: "What changed?" },
    ] as ChatMessage[];

    expect(formatter.format(messages).blocks).toEqual([{ type: "text", text: "What changed?" }]);

    const result = formatter.format(messages, { includeSystemPrompt: true });
    expect(result.includedSystemPrompt).toBe(true);
    expect(result.blocks).toEqual([
      { type: "text", text: "System instructions:\nBe precise." },
      { type: "text", text: "What changed?" },
    ]);
  });

  it("sends image data blocks only when the agent supports images", () => {
    const formatter = new AcpMessageFormatter();
    const messages = [
      {
        role: "user",
        content: [
          {
            type: "image_url",
            image_url: {
              url: "data:image/png;base64,abc123",
            },
          },
        ],
      },
    ] as ChatMessage[];

    expect(formatter.format(messages, { promptCapabilities: { image: true } }).blocks).toEqual([
      {
        type: "image",
        data: "abc123",
        mimeType: "image/png",
        uri: "data:image/png;base64,abc123",
      },
    ]);

    expect(formatter.format(messages, { promptCapabilities: { image: false } }).blocks).toEqual([
      {
        type: "resource_link",
        uri: "data:image/png;base64,abc123",
        name: "image",
        mimeType: "image/png",
      },
    ]);
  });

  it("accepts input_image data from source and top-level fields", () => {
    const formatter = new AcpMessageFormatter();
    const messages = [
      {
        role: "user",
        content: [
          {
            type: "input_image",
            source: {
              data: "data:image/jpeg;base64,fromSource",
            },
          },
          {
            type: "input_image",
            data: "data:image/png;base64,fromData",
          },
        ],
      },
    ] as ChatMessage[];

    expect(formatter.format(messages, { promptCapabilities: { image: true } }).blocks).toEqual([
      {
        type: "image",
        data: "fromSource",
        mimeType: "image/jpeg",
        uri: "data:image/jpeg;base64,fromSource",
      },
      {
        type: "image",
        data: "fromData",
        mimeType: "image/png",
        uri: "data:image/png;base64,fromData",
      },
    ]);
  });

  it("strips data URL prefixes from prompt input images", () => {
    const blocks = AcpMessageFormatter.mapInput(
      {
        text: "look at this",
        files: [
          {
            name: "clipboard.png",
            path: "/tmp/clipboard.png",
            mimeType: "image/jpeg",
            content: "data:image/png;base64,abc123",
          },
          {
            name: "raw.png",
            path: "/tmp/raw.png",
            mimeType: "image/png",
            content: "rawBase64",
          },
        ],
      },
      { image: true },
    );

    expect(blocks).toEqual([
      { type: "text", text: "look at this" },
      { type: "image", data: "abc123", mimeType: "image/png", uri: "/tmp/clipboard.png" },
      { type: "image", data: "rawBase64", mimeType: "image/png", uri: "/tmp/raw.png" },
    ]);
  });

  it("strips data URL prefixes from prompt input audio", () => {
    const blocks = AcpMessageFormatter.mapInput(
      {
        text: "",
        files: [
          {
            name: "clip.wav",
            path: "/tmp/clip.wav",
            mimeType: "audio/mpeg",
            content: "data:audio/wav;base64,def456",
          },
        ],
      },
      { image: true, audio: true },
    );

    expect(blocks).toEqual([{ type: "audio", data: "def456", mimeType: "audio/wav" }]);
  });
});
