/** Error thrown by {@link requestJson} when the server answers with a non-2xx status. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly data: unknown,
  ) {
    super(`Request failed with status code ${status}`);
    this.name = "HttpError";
  }
}

export interface JsonRequestOptions {
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  /** Query string params appended to the URL. */
  params?: Record<string, string>;
  /** JSON-serialized request body. */
  body?: unknown;
  timeoutMs?: number;
}

/**
 * Small `fetch` wrapper for the in-memory MCP servers: sends/receives JSON and,
 * like axios did, rejects on non-2xx responses with the parsed error body.
 */
export async function requestJson<T>(url: string, options: JsonRequestOptions = {}): Promise<T> {
  const target = new URL(url);
  for (const [key, value] of Object.entries(options.params ?? {})) {
    target.searchParams.set(key, value);
  }

  const headers: Record<string, string> = { Accept: "application/json", ...options.headers };
  if (options.body !== undefined) {
    headers["Content-Type"] ??= "application/json";
  }

  const response = await fetch(target, {
    method: options.method ?? (options.body === undefined ? "GET" : "POST"),
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: options.timeoutMs ? AbortSignal.timeout(options.timeoutMs) : undefined,
  });

  const text = await response.text();
  let data: unknown = text;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      // Keep the raw text (e.g. an HTML error page).
    }
  }

  if (!response.ok) {
    throw new HttpError(response.status, data);
  }
  return data as T;
}
