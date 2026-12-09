import zod from "zod";
import { defineRouteContract } from "../common";

/**
 * How the daemon was installed. Only `standalone` (the compiled binary from
 * install.sh / install.ps1) can update itself; `bundled` updates with the
 * desktop app and `source` is a dev checkout.
 */
export const DaemonInstallKindSchema = zod.enum(["bundled", "standalone", "source"]);
export type DaemonInstallKind = zod.infer<typeof DaemonInstallKindSchema>;

export const DaemonUpdateStatusSchema = zod.object({
  currentVersion: zod.string(),
  /** Latest published release, or null when the check failed (offline, rate limited). */
  latestVersion: zod.string().nullable(),
  hasUpdate: zod.boolean(),
  installKind: DaemonInstallKindSchema,
  /** True when `daemon.applyUpdate` can replace this daemon's binary. */
  canSelfUpdate: zod.boolean(),
  /** True when a service manager restarts the daemon after it exits. */
  supervised: zod.boolean(),
  releaseUrl: zod.string().nullable(),
});
export type DaemonUpdateStatus = zod.infer<typeof DaemonUpdateStatusSchema>;

export const daemonGetUpdateStatusRoute = defineRouteContract({
  name: "daemon.getUpdateStatus",
  input: zod.object({ force: zod.boolean().optional() }).default({}),
  output: zod.object({ status: DaemonUpdateStatusSchema }),
});

export const daemonApplyUpdateRoute = defineRouteContract({
  name: "daemon.applyUpdate",
  input: zod.object({}).default({}),
  output: zod.object({
    updated: zod.boolean(),
    fromVersion: zod.string(),
    toVersion: zod.string(),
    webUpdated: zod.boolean(),
    /** The daemon is shutting down so its supervisor starts the new binary. */
    restarting: zod.boolean(),
    /** Set when the update was installed but someone has to restart the daemon. */
    restartHint: zod.string().nullable(),
  }),
});

export const IssueReportLogLineSchema = zod.object({
  ts: zod.number(),
  level: zod.enum(["debug", "info", "warn", "error"]),
  text: zod.string(),
});
export type IssueReportLogLine = zod.infer<typeof IssueReportLogLineSchema>;

/**
 * Everything the daemon can tell about a failure, already redacted (keys,
 * tokens, home paths, private hosts, query strings). The UI lets the user pick
 * which sections go into the issue.
 */
export const IssueReportSchema = zod.object({
  generatedAt: zod.number(),
  environment: zod.object({
    daemonVersion: zod.string(),
    installKind: DaemonInstallKindSchema,
    os: zod.string(),
    arch: zod.string(),
    runtime: zod.string(),
    uptimeSeconds: zod.number(),
    logFile: zod.string().nullable(),
  }),
  session: zod
    .object({
      agentId: zod.string().nullable(),
      providerId: zod.string().nullable(),
      modelId: zod.string().nullable(),
      status: zod.string().nullable(),
    })
    .nullable(),
  error: zod
    .object({
      message: zod.string(),
      details: zod.string().nullable(),
      occurredAt: zod.number().nullable(),
    })
    .nullable(),
  /** The user prompt that triggered the failed turn (redacted, truncated). */
  prompt: zod.string().nullable(),
  /** Log lines around the failure (or the most recent ones without a message). */
  logs: zod.array(IssueReportLogLineSchema),
});
export type IssueReport = zod.infer<typeof IssueReportSchema>;

export const daemonCollectIssueReportRoute = defineRouteContract({
  name: "daemon.collectIssueReport",
  input: zod
    .object({
      sessionId: zod.string().optional(),
      /** The failed assistant message; anchors the error and the log window. */
      messageId: zod.string().optional(),
    })
    .default({}),
  output: zod.object({ report: IssueReportSchema }),
});

/**
 * Writes a triage folder (playbook, context, redacted log copy) on the
 * daemon's machine and returns the message to start an agent chat with.
 */
export const daemonPrepareTriageRoute = defineRouteContract({
  name: "daemon.prepareTriage",
  input: zod
    .object({
      sessionId: zod.string().optional(),
      messageId: zod.string().optional(),
      /** What the user said happened; goes into the seed message. */
      description: zod.string().optional(),
    })
    .default({}),
  output: zod.object({
    /** Absolute path on the daemon's machine; used as the chat's project folder. */
    dir: zod.string(),
    seedMessage: zod.string(),
  }),
});
