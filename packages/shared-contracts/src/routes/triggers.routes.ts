import zod from "zod";
import { defineRouteContract } from "../common";

export const triggerConfigSchema = zod.object({
  path: zod.string().max(2000).optional(),
  pattern: zod.string().max(200).optional(),
  url: zod.string().max(2000).optional(),
  method: zod.enum(["GET", "POST"]).optional(),
  body: zod.string().max(20_000).optional(),
  every: zod.string().max(40).optional(),
  match: zod.string().max(400).optional(),
  jsonPath: zod.string().max(400).optional(),
  token: zod.string().max(2000).optional(),
  tokenHeader: zod.string().max(200).optional(),
  headers: zod.record(zod.string(), zod.string()).optional(),
  command: zod.string().max(4000).optional(),
  cwd: zod.string().max(2000).optional(),
  timeout: zod.string().max(40).optional(),
  follow: zod.boolean().optional(),
  kind: zod.enum(["sse", "websocket"]).optional(),
  event: zod.string().max(200).optional(),
});

const whenSchema = zod.record(zod.string(), zod.unknown());

export const triggerSchema = zod.object({
  id: zod.string(),
  name: zod.string(),
  type: zod.enum(["webhook", "folder", "http", "command", "stream"]),
  config: triggerConfigSchema,
  prompt: zod.string(),
  agentId: zod.string(),
  sessionId: zod.string().nullable(),
  /** Folder new sessions open; null uses the agent's default project. */
  projectDir: zod.string().nullable(),
  /** Base branch for a git worktree per new session; null works in projectDir itself. */
  worktreeBase: zod.string().nullable(),
  trust: zod.enum(["owner", "outside"]),
  enabled: zod.boolean(),
  webhookPath: zod.string().nullable(),
  /** Absolute URL to call the webhook; null until the daemon's origin is known. */
  webhookUrl: zod.string().nullable(),
  secret: zod.string().nullable(),
  when: whenSchema,
  lastRunAt: zod.number().int().nullable(),
  lastEventAt: zod.number().int().nullable(),
  lastError: zod.string().nullable(),
  createdAt: zod.number().int(),
  updatedAt: zod.number().int(),
});

export const triggerUpsertInputSchema = zod
  .object({
    id: zod.string().min(1).optional(),
    name: zod.string().min(1).max(200),
    type: zod.enum(["webhook", "folder", "http", "command", "stream"]),
    config: triggerConfigSchema,
    prompt: zod.string().min(1).max(20_000),
    agentId: zod.string().min(1),
    sessionId: zod.string().nullable().optional(),
    projectDir: zod.string().max(2000).nullable().optional(),
    worktreeBase: zod.string().max(200).nullable().optional(),
    trust: zod.enum(["owner", "outside"]).optional(),
    enabled: zod.boolean().optional(),
    when: whenSchema.optional(),
  })
  .superRefine((input, ctx) => {
    const require_ = (field: "path" | "url" | "command", message: string) => {
      if (!input.config[field]?.trim()) {
        ctx.addIssue({ code: "custom", path: ["config", field], message });
      }
    };
    if (input.type === "folder") {
      require_("path", "A folder trigger needs a path.");
    }
    if (input.type === "http") {
      require_("url", "An HTTP trigger needs a URL.");
    }
    if (input.type === "command") {
      require_("command", "A command trigger needs a command line.");
    }
    if (input.type === "stream") {
      const url = input.config.url?.trim();
      if (!url) {
        ctx.addIssue({ code: "custom", path: ["config", "url"], message: "An event stream trigger needs a URL." });
      } else if (!/^(https?|wss?):\/\//.test(url)) {
        ctx.addIssue({
          code: "custom",
          path: ["config", "url"],
          message: "The stream URL must start with https://, http://, wss://, or ws://.",
        });
      }
    }
    if (input.type === "http") {
      const url = input.config.url?.trim();
      if (url && !/^https?:\/\//.test(url)) {
        ctx.addIssue({
          code: "custom",
          path: ["config", "url"],
          message: "The HTTP URL must start with http:// or https://.",
        });
      }
    }
    if (input.type === "command" && (input.trust ?? "outside") !== "owner") {
      ctx.addIssue({
        code: "custom",
        path: ["trust"],
        message: "Command triggers run code on this machine and require owner trust.",
      });
    }
  });

export const triggersListRoute = defineRouteContract({
  name: "triggers.list",
  input: zod.object({}),
  output: zod.object({ triggers: zod.array(triggerSchema) }),
});

export const triggersUpsertRoute = defineRouteContract({
  name: "triggers.upsert",
  input: triggerUpsertInputSchema,
  output: zod.object({ trigger: triggerSchema }),
});

export const triggersRemoveRoute = defineRouteContract({
  name: "triggers.remove",
  input: zod.object({ id: zod.string().min(1) }),
  output: zod.object({ removed: zod.boolean() }),
});

export const triggersToggleRoute = defineRouteContract({
  name: "triggers.toggle",
  input: zod.object({ id: zod.string().min(1), enabled: zod.boolean() }),
  output: zod.object({ trigger: triggerSchema }),
});
