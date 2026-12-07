import zod from "zod";
import { defineRouteContract } from "../common";

/**
 * Push notifications through ntfy (https://ntfy.sh or a self-hosted server). The daemon
 * publishes to a topic; any device subscribed to it in the ntfy app gets the alert, also when
 * Argos mobile is closed. See docs/features/mobile-push-ntfy.
 */
export const pushEventsSchema = zod.object({
  /** A chat stopped to ask for permission, a question or a form. */
  needsYou: zod.boolean(),
  /** A turn finished (the agent stopped working). */
  finished: zod.boolean(),
  /** A turn ended with an error. */
  failed: zod.boolean(),
  /** A scheduled task's "notify" action ran. */
  scheduled: zod.boolean(),
});

export const pushSettingsSchema = zod.object({
  enabled: zod.boolean(),
  /** ntfy server origin, e.g. "https://ntfy.sh". */
  server: zod.string().url().max(500),
  /** Topic name: anyone who knows it can subscribe, so it should be long and random. */
  topic: zod
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9_-]+$/),
  /** Access token for a protected server; null for none. Never returned by getSettings. */
  token: zod.string().max(500).nullable(),
  events: pushEventsSchema,
});

/** What clients see: the token is replaced by whether one is set. */
export const pushSettingsViewSchema = pushSettingsSchema.omit({ token: true }).extend({ hasToken: zod.boolean() });

export const pushGetSettingsRoute = defineRouteContract({
  name: "push.getSettings",
  input: zod.object({}).default({}),
  output: zod.object({ settings: pushSettingsViewSchema }),
});

export const pushSetSettingsRoute = defineRouteContract({
  name: "push.setSettings",
  input: zod.object({
    enabled: zod.boolean().optional(),
    server: pushSettingsSchema.shape.server.optional(),
    topic: pushSettingsSchema.shape.topic.optional(),
    /** A string sets the token, null clears it, absent keeps it. */
    token: pushSettingsSchema.shape.token.optional(),
    events: pushEventsSchema.partial().optional(),
  }),
  output: zod.object({ settings: pushSettingsViewSchema }),
});

export const pushSendTestRoute = defineRouteContract({
  name: "push.sendTest",
  input: zod.object({}).default({}),
  output: zod.object({ sent: zod.boolean(), error: zod.string().nullable() }),
});

export type PushSettings = zod.infer<typeof pushSettingsSchema>;
export type PushSettingsView = zod.infer<typeof pushSettingsViewSchema>;
export type PushSettingsPatch = zod.infer<typeof pushSetSettingsRoute.input>;
