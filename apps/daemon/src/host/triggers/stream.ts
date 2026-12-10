import type { TriggerConfig } from "@argos/shared/triggers";
import type { TriggerSource, TriggerTypeDefinition } from "./types";
import { assertConfigEnvRefs, buildAuthHeaders, readPath, truncate } from "./util";

const MAX_MESSAGE = 200_000;
const MAX_SSE_BUFFER = 1024 * 1024;
const MIN_RETRY_MS = 1000;
const MAX_RETRY_MS = 60_000;

/**
 * Bun's WebSocket takes handshake headers as `new WebSocket(url, { headers })`,
 * but the DOM typings in scope only declare `protocols` for that argument.
 */
function openWebSocket(url: string, headers: Record<string, string>): WebSocket {
  return Reflect.construct(WebSocket, [url, { headers }]) as WebSocket;
}

type StreamEvent = { data: string; event: string; id?: string };

function pickValue(data: string, config: TriggerConfig): unknown {
  if (config.jsonPath) {
    try {
      return readPath(JSON.parse(data), config.jsonPath);
    } catch {
      return undefined;
    }
  }
  if (config.match) {
    try {
      const match = new RegExp(config.match).exec(data);
      return match ? (match[1] ?? match[0]) : undefined;
    } catch {
      return undefined;
    }
  }
  return data;
}

function toText(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (value === undefined) {
    return "";
  }
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function parseSseBlock(block: string): StreamEvent | null {
  let event = "message";
  let id: string | undefined;
  const data: Array<string> = [];
  for (const line of block.split(/\r?\n/)) {
    if (!line || line.startsWith(":")) {
      continue;
    }
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    const value = colon === -1 ? "" : line.slice(colon + 1).replace(/^ /, "");
    if (field === "event") {
      event = value || "message";
    } else if (field === "data") {
      data.push(value);
    } else if (field === "id") {
      id = value;
    }
  }
  return data.length > 0 ? { data: data.join("\n"), event, id } : null;
}

function streamKind(config: TriggerConfig): "sse" | "websocket" {
  // SSE cannot run over ws:// or wss://, so those URLs are always WebSocket.
  if (/^wss?:\/\//.test(config.url ?? "")) {
    return "websocket";
  }
  return config.kind ?? "sse";
}

export const streamTrigger: TriggerTypeDefinition = {
  type: "stream",
  validate(config: TriggerConfig): TriggerConfig {
    const url = config.url?.trim();
    if (!url) {
      throw new Error("An event stream trigger needs a URL.");
    }
    if (!/^(https?|wss?):\/\//.test(url)) {
      throw new Error("The stream URL must start with https://, http://, wss://, or ws://.");
    }
    if (config.match) {
      new RegExp(config.match);
    }
    assertConfigEnvRefs(config);
    return {
      ...config,
      url,
      kind: config.kind,
      event: config.event?.trim() || undefined,
      jsonPath: config.jsonPath?.trim() || undefined,
      token: config.token?.trim() || undefined,
    };
  },
  create(config: TriggerConfig, context): TriggerSource {
    const kind = streamKind(config);
    let stopped = false;
    let controller: AbortController | null = null;
    let socket: WebSocket | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let retryMs = MIN_RETRY_MS;
    let lastError: string | null = null;

    const setError = (message: string | null) => {
      if (message !== lastError) {
        lastError = message;
        context.setStatus({ lastError: message });
      }
    };

    const emitData = (data: string, event: string, id?: string) => {
      const value = pickValue(data, config);
      if (config.match && value === undefined) {
        return;
      }
      context.emit({
        type: "message",
        payload: { value: truncate(toText(value), MAX_MESSAGE), raw: truncate(data, MAX_MESSAGE), event, id },
        dedupeKey: id ? `${config.url}#${id}` : undefined,
      });
    };

    const scheduleRetry = (connect: () => void) => {
      if (stopped) {
        return;
      }
      retryTimer = setTimeout(connect, retryMs);
      retryMs = Math.min(retryMs * 2, MAX_RETRY_MS);
    };

    const connectSse = async (): Promise<void> => {
      if (stopped) {
        return;
      }
      controller = new AbortController();
      const onAbort = () => controller?.abort();
      context.signal.addEventListener("abort", onAbort, { once: true });
      try {
        const headers = buildAuthHeaders(config, { accept: "text/event-stream", "cache-control": "no-cache" });
        const lastId = context.state.get<string>("lastId");
        if (lastId) {
          headers["last-event-id"] = lastId;
        }
        const response = await fetch(config.url!, { headers, signal: controller.signal });
        if (!response.ok || !response.body) {
          throw new Error(`Stream responded with HTTP ${response.status}.`);
        }
        retryMs = MIN_RETRY_MS;
        setError(null);
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        while (!stopped) {
          const chunk = await reader.read();
          if (chunk.done) {
            break;
          }
          buffer += decoder.decode(chunk.value, { stream: true });
          if (buffer.length > MAX_SSE_BUFFER) {
            await reader.cancel();
            throw new Error(`SSE event exceeded ${MAX_SSE_BUFFER} bytes.`);
          }
          let boundary = buffer.search(/\r?\n\r?\n/);
          while (boundary !== -1) {
            const block = buffer.slice(0, boundary);
            buffer = buffer.slice(boundary).replace(/^\r?\n\r?\n/, "");
            const parsed = parseSseBlock(block);
            if (parsed) {
              if (!config.event || parsed.event === config.event) {
                emitData(parsed.data, parsed.event, parsed.id);
              }
              if (parsed.id) {
                context.state.set("lastId", parsed.id);
              }
            }
            boundary = buffer.search(/\r?\n\r?\n/);
          }
        }
        if (!stopped) {
          throw new Error("The stream ended.");
        }
      } catch (error) {
        if (stopped) {
          return;
        }
        setError(error instanceof Error ? error.message : String(error));
        scheduleRetry(() => void connectSse());
      } finally {
        context.signal.removeEventListener("abort", onAbort);
        controller = null;
      }
    };

    const connectWebSocket = (): void => {
      if (stopped) {
        return;
      }
      let headers: Record<string, string>;
      try {
        headers = buildAuthHeaders(config);
      } catch (error) {
        setError(error instanceof Error ? error.message : String(error));
        scheduleRetry(connectWebSocket);
        return;
      }
      socket = openWebSocket(config.url!, headers);
      socket.onopen = () => {
        retryMs = MIN_RETRY_MS;
        setError(null);
      };
      socket.onmessage = (message) => {
        const data = typeof message.data === "string" ? message.data : "";
        if (data) {
          emitData(data, "message");
        }
      };
      socket.onerror = () => setError("The WebSocket connection failed.");
      socket.onclose = () => {
        if (!stopped) {
          scheduleRetry(connectWebSocket);
        }
      };
    };

    const connect = () => {
      if (kind === "websocket") {
        connectWebSocket();
      } else {
        void connectSse();
      }
    };

    return {
      async start() {
        stopped = false;
        connect();
      },
      async stop() {
        stopped = true;
        if (retryTimer) {
          clearTimeout(retryTimer);
          retryTimer = null;
        }
        controller?.abort();
        if (socket) {
          try {
            socket.close();
          } catch {
            // already closed
          }
          socket = null;
        }
      },
    };
  },
};
