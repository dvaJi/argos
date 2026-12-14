import { ArgosError } from "./errors";

export type RouteResponse = {
  requestId?: string;
  ok?: boolean;
  output?: unknown;
  error?: { code?: string; message?: string };
};

/** Route calls sent over the event socket that wait for their `route:response`. */
export class SocketRequests {
  private nextId = 0;
  private readonly waiting = new Map<string, (response: RouteResponse | ArgosError) => void>();

  /** `send` gets the message to put on the socket. */
  request<T>(
    route: string,
    input: unknown,
    timeoutMs: number,
    send: (message: unknown) => Promise<unknown>,
  ): Promise<T> {
    this.nextId += 1;
    const requestId = `route-${this.nextId}`;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(
        () => this.settle(requestId, new ArgosError("request_timeout", "The server took too long to answer.")),
        timeoutMs,
      );
      this.waiting.set(requestId, (response) => {
        clearTimeout(timer);
        if (response instanceof ArgosError) {
          reject(response);
        } else if (response.ok) {
          resolve(response.output as T);
        } else {
          const { code = "route_failed", message = `${route} failed` } = response.error ?? {};
          reject(new ArgosError(code, message));
        }
      });
      send({ type: "route", requestId, route, input }).catch(() => this.settle(requestId, dropped()));
    });
  }

  handle(response: RouteResponse): void {
    if (response.requestId) {
      this.settle(response.requestId, response);
    }
  }

  /** The socket is gone, and so are the answers to what was sent on it. */
  failAll(): void {
    for (const requestId of this.waiting.keys()) {
      this.settle(requestId, dropped());
    }
  }

  private settle(requestId: string, response: RouteResponse | ArgosError): void {
    const done = this.waiting.get(requestId);
    this.waiting.delete(requestId);
    done?.(response);
  }
}

const dropped = () =>
  new ArgosError(
    "connection_lost",
    "The connection dropped before the server answered. It may still be working on it: refresh in a moment.",
  );
