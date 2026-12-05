/**
 * Desktop-only capability surface.
 *
 * Single source of truth for routes and events that require Electron and are
 * never available through the daemon. Consumed by:
 * - Electron HybridBridge (routes these to IPC instead of WS)
 * - Browser capability gate (hides/disables these in web mode)
 * - Daemon (returns explicit "not available" errors for these routes)
 */

export const DESKTOP_ONLY_ROUTE_PREFIXES = [
  "window.",
  "browser.",
  "tab.",
  "dialog.",
  "upgrade.",
  "system.openSettings",
  "system.getAnimationSettings",
  "settings.listSystemFonts",
  "settings.ready",
  "device.selectDirectory",
  "device.selectFiles",
  "device.restartApp",
  "device.resetDataByType",
  "project.openDirectory",
  "project.selectDirectory",
  "project.pathExists",
  "file.saveImage",
  "file.copyImage",
  // `revealFileInFolder`/`openFile` use the Electron `shell` module and stay
  // desktop-only. All other workspace routes (tree, git, file edit, preview) are
  // implemented in the daemon so they work in web/headless mode too.
  "workspace.revealFileInFolder",
  "workspace.openFile",
  "sync.openFolder",
  // Settings-surface capabilities that drive Electron-resident subsystems
  // (desktop updater, native pickers, local tool folders, desktop config).
  // Each is handled by the desktop main kernel only.
  "config.getUpdateChannel",
  "config.setUpdateChannel",
  "config.getProxyMode",
  "config.setProxyMode",
  "config.getCustomProxyUrl",
  "config.setCustomProxyUrl",
  "config.openLoggingFolder",
  "config.setMaxFileSize",
  "config.getMaxFileSize",
  "config.getSkillDraftSuggestionsEnabled",
  "config.setSkillDraftSuggestionsEnabled",
  "config.getHooksNotificationsConfig",
  "config.setHooksNotificationsConfig",
  "config.testHookCommand",
  "plugins.invokeDesktopAction",
  "skillsync.",
  "oauth.",
  "nowledgeMem.",
  "providers.getKeyStatus",
  "providers.updateRateLimit",
  "providers.syncModelScopeMcpServers",
  "skills.readSkillFile",
] as const;

export const DESKTOP_ONLY_EVENT_PREFIXES = ["window.", "browser.", "dialog.", "upgrade."] as const;

export function isDesktopOnlyRoute(route: string): boolean {
  return DESKTOP_ONLY_ROUTE_PREFIXES.some((prefix) => route === prefix || route.startsWith(prefix));
}

export function isDesktopOnlyEvent(eventName: string): boolean {
  return DESKTOP_ONLY_EVENT_PREFIXES.some((prefix) => eventName.startsWith(prefix));
}

/**
 * Routes that describe the machine showing the UI rather than the active
 * daemon's machine (window chrome, shortcut labels, desktop updates). The daemon
 * also serves them, for browser mode, but an Electron window connected to a
 * remote machine must answer them locally: a Linux remote would otherwise make
 * a Windows window draw Linux window buttons next to the native ones.
 */
export const CLIENT_LOCAL_ROUTES = ["device.getInfo"] as const;

export function isClientLocalRoute(route: string): boolean {
  return (CLIENT_LOCAL_ROUTES as ReadonlyArray<string>).includes(route);
}
