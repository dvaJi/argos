/**
 * Event system constant definitions
 * This may look duplicated with main/events.ts, but it isn't: this file only contains events pushed from main to renderer
 *
 * Event names are grouped by functional domain using a unified naming convention:
 * - Use a colon to separate the domain from the specific event
 * - Use lowercase and hyphens to join multiple words
 */

// Streaming-related events
export const STREAM_EVENTS = {
  RESPONSE: "stream:response", // Replaces stream-response
  END: "stream:end", // Replaces stream-end
  ERROR: "stream:error", // Replaces stream-error
  PERMISSION_UPDATED: "stream:permission-updated", // Permission state updated; notifies renderer to refresh UI
};

export const APP_RUNTIME_EVENTS = {
  WINDOW_FOCUSED: "window-focused",
  WINDOW_BLURRED: "window-blurred",
};

// Settings related events
export const SETTINGS_EVENTS = {
  READY: "settings:ready",
  NAVIGATE: "settings:navigate",
  CHECK_FOR_UPDATES: "settings:check-for-updates",
  PROVIDER_INSTALL: "settings:provider-install",
};

export const DEV_EVENTS = {
  START_GUIDED_ONBOARDING: "dev:start-guided-onboarding",
};

// Rate limit-related events
export const RATE_LIMIT_EVENTS = {
  CONFIG_UPDATED: "rate-limit:config-updated",
  REQUEST_QUEUED: "rate-limit:request-queued",
  REQUEST_EXECUTED: "rate-limit:request-executed",
  LIMIT_EXCEEDED: "rate-limit:limit-exceeded",
};

// DeepLink-related events
export const DEEPLINK_EVENTS = {
  PROTOCOL_RECEIVED: "deeplink:protocol-received",
  START: "deeplink:start",
  MCP_INSTALL: "deeplink:mcp-install",
};

// Global notification-related events
export const NOTIFICATION_EVENTS = {
  SHOW_ERROR: "notification:show-error", // Show error notification
  DATABASE_REPAIR_SUGGESTED: "notification:database-repair-suggested",
  SYS_NOTIFY_CLICKED: "notification:sys-notify-clicked", // System notification click event
  DATA_RESET_COMPLETE_DEV: "notification:data-reset-complete-dev", // Dev environment data reset complete notification
};

export const SHORTCUT_EVENTS = {
  ZOOM_IN: "shortcut:zoom-in",
  ZOOM_OUT: "shortcut:zoom-out",
  ZOOM_RESUME: "shortcut:zoom-resume",
  CREATE_NEW_CONVERSATION: "shortcut:create-new-conversation",
  TOGGLE_SPOTLIGHT: "shortcut:toggle-spotlight",
  TOGGLE_SIDEBAR: "shortcut:toggle-sidebar",
  TOGGLE_WORKSPACE: "shortcut:toggle-workspace",
  GO_SETTINGS: "shortcut:go-settings",
  CLEAN_CHAT_HISTORY: "shortcut:clean-chat-history",
  DELETE_CONVERSATION: "shortcut:delete-conversation",
};

// Skill sync events (cross-tool synchronization)
export const SKILL_SYNC_EVENTS = {
  NEW_DISCOVERIES: "skill-sync:new-discoveries", // New skills discovered
};

// Knowledge base events moved to the daemon event catalog
// ("knowledge.fileUpdated" / "knowledge.fileProgress" in @argos/shared-contracts).

// Workspace events
export const WORKSPACE_EVENTS = {
  INVALIDATED: "workspace:files-changed", // Workspace invalidation event
  FILES_CHANGED: "workspace:files-changed", // Legacy alias
  INSERT_REFERENCE_REQUESTED: "workspace:insert-reference-requested",
};
