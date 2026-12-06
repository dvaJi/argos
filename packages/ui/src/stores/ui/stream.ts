import { Store } from "@tanstack/store";
import type { AssistantMessageBlock } from "@argos/shared/types/agent-interface";

export const streamStateStore = new Store({
  isStreaming: false,
  streamingBlocks: [] as Array<AssistantMessageBlock>,
  currentStreamSessionId: null as string | null,
  currentStreamMessageId: null as string | null,
  streamRevision: 0,
  streamStartedAt: 0,
});

export const setStream = (sessionId: string, blocks: Array<AssistantMessageBlock>, messageId?: string): void => {
  streamStateStore.setState((prev) => ({
    ...prev,
    isStreaming: true,
    currentStreamSessionId: sessionId,
    currentStreamMessageId: messageId ?? null,
    streamingBlocks: blocks,
    streamStartedAt: prev.streamStartedAt || Date.now(),
    streamRevision: prev.streamRevision + 1,
  }));
};

export const clearStreamingState = (): void => {
  streamStateStore.setState((prev) => ({
    ...prev,
    isStreaming: false,
    streamingBlocks: [],
    currentStreamSessionId: null,
    currentStreamMessageId: null,
    streamStartedAt: 0,
    streamRevision: prev.streamRevision + 1,
  }));
};
