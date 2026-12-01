const CommandKey = "CommandOrControl";

const ShiftKey = "Shift";

// Register tab number shortcut keys (1-8) -> Fixed CommandKey+1 ~ CommandKey+8 to switch tabs
// Below are regular shortcut key definitions
const rendererShortcutKey = {
  NewConversation: `${CommandKey}+N`,
  QuickSearch: `${CommandKey}+P`,
  ToggleSidebar: `${CommandKey}+B`,
  ToggleWorkspace: `${CommandKey}+J`,
  NewWindow: `${CommandKey}+${ShiftKey}+N`,
  CloseWindow: `${CommandKey}+W`,
  ZoomIn: `${CommandKey}+=`,
  ZoomOut: `${CommandKey}+-`,
  ZoomResume: `${CommandKey}+0`,
  GoSettings: `${CommandKey}+,`,
  CleanChatHistory: `${CommandKey}+L`,
  DeleteConversation: `${CommandKey}+D`,
};

// System-level shortcut keys
const systemShortcutKey = {
  ShowHideWindow: `${CommandKey}+O`,
  Quit: `${CommandKey}+Q`,
};

export const defaultShortcutKey = {
  ...rendererShortcutKey,
  ...systemShortcutKey,
};

type ShortcutKey = keyof typeof defaultShortcutKey;

export type ShortcutKeySetting = Record<ShortcutKey, string>;
