import type { TriggerConfig } from "@argos/shared/triggers";
import type { TriggerSource, TriggerTypeDefinition } from "./types";
import { assertConfigEnvRefs, buildAuthHeaders, parseDuration, readPath, truncate } from "./util";

const MAX_BYTES = 1024 * 1024;
const REQUEST_TIMEOUT_MS = 20_000;
const MAX_BACKOFF_MS = 15 * 60_000;

function sameValue(left: unknown, right: unknown): boolean {
  if (left === right) {
    return true;
  }
  try {
    return JSON.stringify(left) === JSON.stringify(right);
  } catch {
    return false;
  }
}

function pickValue(text: string, config: TriggerConfig): unknown {
  if (config.jsonPath) {
    try {
      return readPath(JSON.parse(text), config.jsonPath);
    } catch {
      return undefined;
    }
  }
  if (config.match) {
    try {
      const match = new RegExp(config.match).exec(text);
      return match ? (match[1] ?? match[0]) : undefined;
    } catch {
      return undefined;
    }
  }
  return text;
}

export const httpTrigger: TriggerTypeDefinition = {
  type: "http",
  validate(config: TriggerConfig): TriggerConfig {
    const url = config.url?.trim();
    if (!url) {
      throw new Error("An HTTP trigger needs a URL.");
    }
    if (!/^https?:\/\//.test(url)) {
      throw new Error("The HTTP URL must start with http:// or https://.");
    }
    if (config.match) {
      new RegExp(config.match);
    }
    assertConfigEnvRefs(config);
    return {
      ...config,
      url,
      method: config.method === "POST" ? "POST" : "GET",
      every: config.every?.trim() || "5m",
      jsonPath: config.jsonPath?.trim() || undefined,
      match: config.match || undefined,
      token: config.token?.trim() || undefined,
      tokenHeader: config.tokenHeader?.trim() || undefined,
    };
  },
  create(config: TriggerConfig, context): TriggerSource {
    const baseInterval = parseDuration(config.every, 300_000, 30_000);
    let timer: ReturnType<typeof setTimeout> | null = null;
    let controller: AbortController | null = null;
    let stopped = false;
    let failures = 0;
    let lastError: string | null = null;
    let down = false;

    const setError = (message: string | null) => {
      if (message !== lastError) {
        lastError = message;
        context.setStatus({ lastError: message });
      }
    };

    const poll = async () => {
      if (stopped) {
        return;
      }
      controller = new AbortController();
      const onAbort = () => controller?.abort();
      context.signal.addEventListener("abort", onAbort, { once: true });
      const timeout = setTimeout(() => controller?.abort(), REQUEST_TIMEOUT_MS);
      try {
        const headers = buildAuthHeaders(config);
        const response = await fetch(config.url!, {
          method: config.method ?? "GET",
          headers,
          body: config.method === "POST" ? (config.body ?? "") : undefined,
          signal: controller.signal,
          redirect: "follow",
        });
        if (!response.ok) {
          throw new Error(`HTTP ${response.status} ${response.statusText}`.trim());
        }
        const reader = response.body?.getReader();
        let text = "";
        if (reader) {
          const decoder = new TextDecoder();
          let bytes = 0;
          while (true) {
            const chunk = await reader.read();
            if (chunk.done) {
              break;
            }
            bytes += chunk.value.byteLength;
            if (bytes > MAX_BYTES) {
              await reader.cancel();
              throw new Error(`Response is larger than ${MAX_BYTES} bytes.`);
            }
            text += decoder.decode(chunk.value, { stream: true });
          }
          text += decoder.decode();
        } else {
          text = await response.text();
        }

        const value = pickValue(text, config);
        const previous = context.state.get<unknown>("value");
        const hadBaseline = context.state.get<boolean>("baseline") === true;
        context.state.set("value", value);
        if (!hadBaseline) {
          context.state.set("baseline", true);
        } else if (!sameValue(previous, value)) {
          context.emit({
            type: "changed",
            payload: {
              url: config.url,
              value: truncate(toText(value), 20_000),
              previous: truncate(toText(previous), 20_000),
            },
          });
        }
        if (down) {
          down = false;
          context.emit({ type: "up", payload: { url: config.url } });
        }
        failures = 0;
        setError(null);
      } catch (error) {
        if (stopped) {
          return;
        }
        failures += 1;
        setError(error instanceof Error ? error.message : String(error));
        if (failures >= 3 && !down) {
          down = true;
          context.emit({ type: "down", payload: { url: config.url, error: lastError } });
        }
      } finally {
        clearTimeout(timeout);
        context.signal.removeEventListener("abort", onAbort);
        controller = null;
      }
      if (stopped) {
        return;
      }
      const delay = Math.min(baseInterval * 2 ** Math.min(failures, 5), Math.max(MAX_BACKOFF_MS, baseInterval));
      timer = setTimeout(() => void poll(), delay);
    };

    const toText = (value: unknown): string => {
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
    };

    return {
      async start() {
        stopped = false;
        void poll();
      },
      async stop() {
        stopped = true;
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        controller?.abort();
      },
    };
  },
};
