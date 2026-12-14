import crypto from "node:crypto";
import type { TriggerConfig } from "@argos/shared/triggers";
import type { TriggerSource, TriggerTypeDefinition } from "./types";

const MAX_BODY = 1024 * 1024;
const MAX_REQUESTS_PER_MINUTE = 120;
const KEPT_HEADERS = [
  "content-type",
  "user-agent",
  "x-github-event",
  "x-github-delivery",
  "x-event-type",
  "x-request-id",
];

function timingSafeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function bearerToken(request: Request): string {
  const authorization = request.headers.get("authorization") ?? "";
  return authorization.startsWith("Bearer ") ? authorization.slice("Bearer ".length) : "";
}

function signatureHeader(request: Request): string {
  return (request.headers.get("x-hub-signature-256") ?? request.headers.get("x-signature") ?? "").replace(
    /^sha256=/i,
    "",
  );
}

function verifySignature(signature: string, rawBody: Uint8Array, secret: string): boolean {
  const expected = crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
  return timingSafeEqual(signature.toLowerCase(), expected);
}

/** Reads the body up to `limit` bytes; returns null when it is larger. */
async function readBody(request: Request, limit: number): Promise<Uint8Array | null> {
  const declared = Number(request.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > limit) {
    return null;
  }
  if (!request.body) {
    return new Uint8Array();
  }
  const reader = request.body.getReader();
  const chunks: Array<Uint8Array> = [];
  let total = 0;
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) {
      break;
    }
    total += chunk.value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(chunk.value);
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

export const webhookTrigger: TriggerTypeDefinition = {
  type: "webhook",
  usesSecret: true,
  validate(config: TriggerConfig): TriggerConfig {
    return config;
  },
  create(config: TriggerConfig, context): TriggerSource {
    void config;
    let stopped = false;
    let windowStart = Date.now();
    let windowCount = 0;

    return {
      async start() {
        stopped = false;
      },
      async stop() {
        stopped = true;
      },
      async handleRequest(request: Request): Promise<Response> {
        if (stopped) {
          return Response.json({ error: "not_found" }, { status: 404 });
        }
        const secret = context.secret;
        const bearer = bearerToken(request);
        const signature = signatureHeader(request);
        // Reject unauthenticated requests before reading the body or using the rate budget.
        if (!secret || (!bearer && !signature)) {
          return Response.json({ error: "unauthorized" }, { status: 401 });
        }
        const bearerOk = bearer !== "" && timingSafeEqual(bearer, secret);
        if (bearer && !bearerOk && !signature) {
          return Response.json({ error: "unauthorized" }, { status: 401 });
        }

        const raw = await readBody(request, MAX_BODY);
        if (raw === null) {
          return Response.json({ error: "body_too_large" }, { status: 413 });
        }
        if (!bearerOk && !verifySignature(signature, raw, secret)) {
          return Response.json({ error: "unauthorized" }, { status: 401 });
        }

        // Only verified deliveries count toward the rate limit.
        const now = Date.now();
        if (now - windowStart >= 60_000) {
          windowStart = now;
          windowCount = 0;
        }
        windowCount += 1;
        if (windowCount > MAX_REQUESTS_PER_MINUTE) {
          return Response.json({ error: "rate_limited" }, { status: 429 });
        }

        const text = new TextDecoder().decode(raw);
        let body: unknown = text;
        try {
          body = JSON.parse(text);
        } catch {
          // Keep the raw text.
        }

        const headers: Record<string, string> = {};
        for (const name of KEPT_HEADERS) {
          const value = request.headers.get(name);
          if (value) {
            headers[name] = value;
          }
        }

        const accepted = context.emit({
          type: "received",
          payload: { body, headers },
          dedupeKey: headers["x-github-delivery"],
        });
        if (!accepted) {
          return Response.json({ error: "queue_full" }, { status: 503 });
        }
        return Response.json({ accepted: true }, { status: 202 });
      },
    };
  },
};
