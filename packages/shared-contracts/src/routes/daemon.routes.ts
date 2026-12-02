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
