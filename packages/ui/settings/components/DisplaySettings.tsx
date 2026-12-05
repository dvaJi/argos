import { unsafeCoerce } from "@argos/shared/lib/coerce";
import { useState, useEffect, useRef } from "react";
import { Icon } from "@iconify/react";
import { useRouter } from "@tanstack/react-router";
import { Button } from "#shadcn/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "#shadcn/components/ui/select";
import { Switch } from "#shadcn/components/ui/switch";
import { ButtonGroup } from "#shadcn/components/ui/button-group";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "#shadcn/components/ui/dialog";
import { FLOATING_BUTTON_AVAILABLE } from "@argos/shared/featureFlags";
import {
  useUiSettingsStore,
  updateFontSizeLevel,
  setContentProtectionEnabled as updateContentProtection,
  setNotificationsEnabled as updateNotifications,
} from "#/stores/uiSettingsStore";
import { useFloatingButtonStore, setFloatingButtonEnabled } from "#/stores/floatingButton";
import { useThreadSidebarStore } from "#/stores/ui/threadSidebar";
import { LIFECYCLE_DAY_OPTIONS } from "#/components/threads/threadSidebarLogic";
import type { LifecycleSettings } from "#/components/threads/threadSidebarLogic";
import { useThemeStore } from "#/stores/theme";
import type { ThemeMode } from "#/stores/theme";
import FontSettingsSection from "./display/FontSettingsSection";
import SettingsPageShell from "./control-center/SettingsPageShell";
type ThemePreviewMode = Exclude<ThemeMode, "system">;
const themePreviewStyles: Record<
  ThemePreviewMode,
  {
    window: string;
    toolbar: string;
    sidebar: string;
    content: string;
    accent: string;
    muted: string;
    text: string;
  }
> = {
  light: {
    window: "border-slate-200/80 bg-gradient-to-b from-white via-slate-50 to-slate-100",
    toolbar: "border-slate-200/80 bg-white/90",
    sidebar: "border-slate-200/80 bg-white/90",
    content: "bg-slate-50/80",
    accent: "bg-blue-500/70",
    muted: "bg-slate-200/80",
    text: "bg-slate-300/80",
  },
  dark: {
    window: "border-slate-800/70 bg-gradient-to-b from-slate-950 via-slate-900 to-slate-800",
    toolbar: "border-slate-800/80 bg-slate-900/90",
    sidebar: "border-slate-800/80 bg-slate-900/70",
    content: "bg-slate-900/70",
    accent: "bg-sky-400/70",
    muted: "bg-slate-700/70",
    text: "bg-slate-600/70",
  },
};
const fontSizeOptions = ["text-sm", "text-base", "text-lg", "text-xl", "text-2xl"];
const fontSizeLabels = ["Small", "Default", "Large", "Extra Large", "Extra Extra Large"];
export default function DisplaySettings() {
  const uiSettingsStore = useUiSettingsStore();
  const floatingButtonStore = useFloatingButtonStore();
  const threadSidebar = useThreadSidebarStore();
  const router = useRouter();
  // The standalone settings window has its own router without /archive.
  const canOpenArchive = "/archive" in unsafeCoerce<Record<string, unknown>>(router.routesByPath);
  const [pendingAutoDeleteDays, setPendingAutoDeleteDays] = useState<number | null>(null);
  const themeStore = useThemeStore();
  const [isUpdatingTheme, setIsUpdatingTheme] = useState(false);
  const [fontSizeLevel, setFontSizeLevel] = useState(() => uiSettingsStore.fontSizeLevel);
  const [isContentProtectionDialogOpen, setIsContentProtectionDialogOpen] = useState(false);
  const [newContentProtectionValue, setNewContentProtectionValue] = useState(false);
  const [notificationsEnabled, setNotificationsEnabled] = useState(() => uiSettingsStore.notificationsEnabled);
  const [contentProtectionEnabled, setContentProtectionEnabled] = useState(
    () => uiSettingsStore.contentProtectionEnabled,
  );
  const themeMode = themeStore.themeMode;
  const dir = "ltr";
  const themeOptions = [
    {
      value: "light" as ThemeMode,
      label: "Light",
    },
    {
      value: "dark" as ThemeMode,
      label: "Dark",
    },
    {
      value: "system" as ThemeMode,
      label: "System",
    },
  ];
  const selectThemeMode = async (mode: ThemeMode) => {
    if (themeMode === mode || isUpdatingTheme) {
      return;
    }
    setIsUpdatingTheme(true);
    try {
      await themeStore.setThemeMode(mode);
    } catch (error) {
      console.error("Failed to update theme mode", error);
    }
    setIsUpdatingTheme(false);
  };
  const handleContentProtectionChange = (value: boolean) => {
    setNewContentProtectionValue(value);
    setIsContentProtectionDialogOpen(true);
  };
  const cancelContentProtectionChange = () => {
    setIsContentProtectionDialogOpen(false);
  };
  const confirmContentProtectionChange = () => {
    updateContentProtection(newContentProtectionValue);
    setContentProtectionEnabled(newContentProtectionValue);
    setIsContentProtectionDialogOpen(false);
  };
  useEffect(() => {
    updateFontSizeLevel(fontSizeLevel);
  }, [fontSizeLevel]);

  // Load the experiment flag exactly once: the hook object identity changes
  // every render, so depending on it here would re-read (and clobber) the
  // just-toggled value right after a switch flip.
  const loadThreadSidebarEnabledRef = useRef(threadSidebar.loadThreadSidebarEnabled);
  useEffect(() => {
    void loadThreadSidebarEnabledRef.current();
  }, []);
  const handleNotificationsChange = (value: boolean) => {
    updateNotifications(value);
    setNotificationsEnabled(value);
  };
  const handleFloatingButtonChange = (value: boolean) => setFloatingButtonEnabled(value);
  const handleThreadSidebarChange = (value: boolean) => {
    void threadSidebar.setThreadSidebarEnabled(value);
  };
  const updateLifecycle = (patch: Partial<LifecycleSettings>) => {
    void threadSidebar.setThreadSidebarLifecycle({ ...threadSidebar.lifecycleSettings, ...patch });
  };
  const handleAutoDeleteChange = (days: number | null) => {
    const current = threadSidebar.lifecycleSettings.autoDeleteDays;
    // Enabling (or shortening) auto-delete destroys history: confirm first.
    if (days !== null && (current === null || days < current)) {
      setPendingAutoDeleteDays(days);
      return;
    }
    updateLifecycle({ autoDeleteDays: days });
  };
  const lifecycleRows: Array<{
    key: keyof LifecycleSettings;
    label: string;
    hint: string;
    icon: string;
    onChange: (days: number | null) => void;
  }> = [
    {
      key: "autoSettleDays",
      label: "Auto-settle after",
      hint: "Idle threads move from Active to Settled",
      icon: "lucide:check-check",
      onChange: (days) => updateLifecycle({ autoSettleDays: days }),
    },
    {
      key: "autoArchiveDays",
      label: "Auto-archive after",
      hint: "Settled threads leave the sidebar (restorable from Archived threads)",
      icon: "lucide:archive",
      onChange: (days) => updateLifecycle({ autoArchiveDays: days }),
    },
    {
      key: "autoDeleteDays",
      label: "Auto-delete after",
      hint: "Archived threads are permanently deleted — history is lost",
      icon: "lucide:trash-2",
      onChange: handleAutoDeleteChange,
    },
  ];
  return (
    <>
      <SettingsPageShell title="Appearance" eyebrow="Setup" data-testid="settings-appearance-page">
        <div className="flex w-full flex-col gap-1.5">
          <div className="flex flex-col gap-2 px-2 py-2">
            <div className="flex items-center gap-3">
              <span className="flex min-w-[220px] shrink-0 items-center gap-2 text-sm font-medium" dir={dir}>
                <Icon icon="lucide:sun-moon" className="h-4 w-4 text-muted-foreground" />
                <span className="truncate">Theme</span>
              </span>
              <span className="ml-auto text-xs text-muted-foreground">Select theme</span>
            </div>
            <div className="flex flex-wrap gap-3">
              {themeOptions.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  data-testid="theme-toggle"
                  data-theme-mode={option.value}
                  className={`group relative flex w-full max-w-[120px] basis-[120px] flex-col items-center text-left outline-none transition disabled:cursor-not-allowed disabled:opacity-80`}
                  aria-pressed={themeMode === option.value}
                  disabled={isUpdatingTheme}
                  onClick={() => void selectThemeMode(option.value)}
                >
                  <div
                    className={`relative h-28 w-full rounded-xl border transition-all duration-200 ${themeMode === option.value ? "border-accent-400 shadow-[0_18px_36px_-20px_rgba(34,211,238,0.5)] ring-2 ring-accent-400/30" : "border-border/70 bg-background/30 group-hover:border-muted-foreground/60 group-hover:bg-background/50"}`}
                  >
                    {themeMode === option.value && (
                      <span className="absolute right-4 top-4 flex h-6 w-6 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-sm shadow-primary/30">
                        <Icon icon="lucide:check" className="h-3.5 w-3.5" />
                      </span>
                    )}
                    <div className="absolute inset-2 rounded-[14px]">
                      {option.value !== "system" ? (
                        <div
                          className={`flex h-full w-full flex-col overflow-hidden rounded-[12px] border ${themePreviewStyles[option.value].window}`}
                        >
                          <div
                            className={`flex items-center gap-1 rounded-t-[12px] border-b px-2.5 py-1.5 ${themePreviewStyles[option.value].toolbar}`}
                          >
                            <span className="h-2 w-2 rounded-full bg-red-400/90" />
                            <span className="h-2 w-2 rounded-full bg-amber-400/90" />
                            <span className="h-2 w-2 rounded-full bg-emerald-400/90" />
                          </div>
                          <div className="flex flex-1">
                            <div
                              className={`flex w-14 shrink-0 flex-col gap-1.5 border-r p-2 ${themePreviewStyles[option.value].sidebar}`}
                            >
                              {[1, 2, 3].map((idx) => (
                                <span
                                  key={idx}
                                  className={`h-2 rounded-full ${idx === 1 ? themePreviewStyles[option.value].accent : themePreviewStyles[option.value].muted}`}
                                />
                              ))}
                            </div>
                            <div
                              className={`flex flex-1 flex-col gap-1.5 p-2.5 ${themePreviewStyles[option.value].content}`}
                            >
                              {[1, 2, 3].map((idx) => (
                                <span
                                  key={idx}
                                  className={`h-2.5 rounded-full ${idx === 1 ? themePreviewStyles[option.value].accent : themePreviewStyles[option.value].text}`}
                                />
                              ))}
                              <div
                                className={`mt-auto h-2 w-1/2 rounded-full ${themePreviewStyles[option.value].muted}`}
                              />
                            </div>
                          </div>
                        </div>
                      ) : (
                        <div className="grid h-full w-full grid-cols-2 overflow-hidden rounded-[12px] bg-gradient-to-br from-slate-900/70 via-background/80 to-white/90">
                          <div className="flex flex-col gap-1.5 bg-slate-950/80 p-2">
                            <span className="flex items-center gap-1 text-[10px] font-medium text-slate-200/90">
                              <span className="h-2 w-2 rounded-full bg-sky-400/80" />
                              Dark
                            </span>
                            <span className="h-2 rounded-full bg-sky-400/70" />
                            <span className="h-2 rounded-full bg-slate-700/70" />
                            <span className="h-2 rounded-full bg-slate-700/70" />
                            <div className="mt-auto h-2 w-1/2 rounded-full bg-slate-800/70" />
                          </div>
                          <div className="flex flex-col gap-1.5 bg-white/95 p-2">
                            <span className="flex items-center gap-1 text-[10px] font-medium text-slate-600">
                              <span className="h-2 w-2 rounded-full bg-blue-500/70" />
                              Light
                            </span>
                            <span className="h-2 rounded-full bg-blue-500/60" />
                            <span className="h-2 rounded-full bg-slate-200/80" />
                            <span className="h-2 rounded-full bg-slate-200/80" />
                            <div className="mt-auto h-2 w-1/2 rounded-full bg-slate-300/80" />
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="mt-2 text-xs font-medium text-foreground">{option.label}</div>
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-col gap-2 px-2 py-2">
            <div className="flex items-center gap-3">
              <span className="flex min-w-[220px] shrink-0 items-center gap-2 text-sm font-medium" dir={dir}>
                <Icon icon="lucide:bell" className="h-4 w-4 text-muted-foreground" />
                <span className="truncate">Notifications</span>
              </span>
              <div className="ml-auto">
                <Switch
                  id="notifications-switch"
                  checked={notificationsEnabled}
                  onCheckedChange={handleNotificationsChange}
                />
              </div>
            </div>
            <div className="text-xs text-muted-foreground">Show system notifications for messages and updates</div>
          </div>

          <div className="flex flex-col gap-2 px-2 py-2">
            <span className="flex min-w-[220px] shrink-0 items-center gap-2 text-sm font-medium" dir={dir}>
              <Icon icon="lucide:a-large-small" className="h-4 w-4 text-muted-foreground" />
              <span className="truncate">Font Size</span>
            </span>
            <ButtonGroup className="flex-wrap">
              {fontSizeOptions.map((sizeOption, index) => (
                <Button
                  key={sizeOption}
                  variant={fontSizeLevel === index ? "default" : "outline"}
                  size="sm"
                  className="shrink-0 px-2 py-1.5 text-xs"
                  onClick={() => setFontSizeLevel(index)}
                >
                  {fontSizeLabels[index]}
                </Button>
              ))}
            </ButtonGroup>
          </div>

          <FontSettingsSection />

          <div className="flex items-center gap-3 px-2 py-2">
            <span className="flex min-w-[220px] shrink-0 items-center gap-2 text-sm font-medium" dir={dir}>
              <Icon icon="lucide:monitor" className="h-4 w-4 text-muted-foreground" />
              <span className="truncate">Content Protection</span>
            </span>
            <div className="ml-auto">
              <Switch
                id="content-protection-switch"
                checked={contentProtectionEnabled}
                onCheckedChange={handleContentProtectionChange}
              />
            </div>
          </div>

          {FLOATING_BUTTON_AVAILABLE && (
            <div className="flex flex-col gap-2 px-2 py-2">
              <div className="flex items-center gap-3">
                <span className="flex min-w-[220px] shrink-0 items-center gap-2 text-sm font-medium" dir={dir}>
                  <Icon icon="lucide:mouse-pointer-click" className="h-4 w-4 text-muted-foreground" />
                  <span className="truncate">Floating Button</span>
                </span>
                <div className="ml-auto">
                  <Switch
                    id="floating-button-switch"
                    checked={floatingButtonStore.enabled}
                    onCheckedChange={handleFloatingButtonChange}
                  />
                </div>
              </div>
              <div className="text-xs text-muted-foreground">Show a floating button for quick access</div>
            </div>
          )}

          <div className="flex flex-col gap-2 px-2 py-2">
            <div className="flex items-center gap-3">
              <span className="flex min-w-[220px] shrink-0 items-center gap-2 text-sm font-medium" dir={dir}>
                <Icon icon="lucide:list-todo" className="h-4 w-4 text-muted-foreground" />
                <span className="truncate">Thread Sidebar</span>
                <span className="rounded-full bg-accent/60 px-1.5 py-0.5 text-[10px] font-medium text-accent-foreground">
                  Experiment
                </span>
              </span>
              <div className="ml-auto">
                <Switch
                  id="thread-sidebar-switch"
                  checked={threadSidebar.enabled}
                  onCheckedChange={handleThreadSidebarChange}
                />
              </div>
            </div>
            <div className="text-xs text-muted-foreground">
              Replace the left sidebar with a task-oriented thread list (Pinned, Active, Working, Snoozed, Settled) —
              t3code-inspired
            </div>
            {threadSidebar.enabled && (
              <div
                data-testid="thread-lifecycle-settings"
                className="mt-1 flex flex-col gap-2 border-l border-border pl-3"
              >
                {lifecycleRows.map((row) => {
                  const value = threadSidebar.lifecycleSettings[row.key];
                  return (
                    <div key={row.key} className="flex items-center gap-3">
                      <span className="flex min-w-[200px] shrink-0 flex-col">
                        <span className="flex items-center gap-2 text-sm">
                          <Icon icon={row.icon} className="h-3.5 w-3.5 text-muted-foreground" />
                          {row.label}
                        </span>
                        <span className="text-xs text-muted-foreground">{row.hint}</span>
                      </span>
                      <div className="ml-auto w-32">
                        <Select
                          value={value === null ? "off" : String(value)}
                          onValueChange={(next) => {
                            if (!next) {
                              return;
                            }
                            row.onChange(next === "off" ? null : Number(next));
                          }}
                        >
                          <SelectTrigger id={`thread-lifecycle-${row.key}`} data-testid={`thread-lifecycle-${row.key}`}>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="off">Off</SelectItem>
                            {LIFECYCLE_DAY_OPTIONS.map((days) => (
                              <SelectItem key={days} value={String(days)}>
                                {days} {days === 1 ? "day" : "days"}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
            {canOpenArchive && (
              <Button
                variant="link"
                size="sm"
                className="h-auto self-start px-0 text-xs"
                data-testid="settings-open-archive"
                onClick={() => void router.navigate({ to: "/archive" })}
              >
                <Icon icon="lucide:archive" className="mr-1 h-3.5 w-3.5" />
                View archived threads
              </Button>
            )}
          </div>
        </div>
      </SettingsPageShell>

      <Dialog
        open={pendingAutoDeleteDays !== null}
        onOpenChange={(open) => {
          if (!open) {
            setPendingAutoDeleteDays(null);
          }
        }}
      >
        <DialogContent data-testid="auto-delete-warning">
          <DialogHeader>
            <DialogTitle>Permanently delete archived threads?</DialogTitle>
            <DialogDescription>
              Archived threads older than {pendingAutoDeleteDays} {pendingAutoDeleteDays === 1 ? "day" : "days"} will be
              permanently deleted, including their entire conversation history. Threads that are already past this age
              are deleted right away. This cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPendingAutoDeleteDays(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                updateLifecycle({ autoDeleteDays: pendingAutoDeleteDays });
                setPendingAutoDeleteDays(null);
              }}
            >
              Enable auto-delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={isContentProtectionDialogOpen} onOpenChange={setIsContentProtectionDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Content Protection</DialogTitle>
            <DialogDescription>
              {newContentProtectionValue
                ? "Content protection will be enabled. This may affect screen capture."
                : "Content protection will be disabled."}
              <div className="mt-2 font-medium">The app needs to restart for changes to take effect.</div>
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={cancelContentProtectionChange}>
              Cancel
            </Button>
            <Button
              variant={newContentProtectionValue ? "default" : "destructive"}
              onClick={confirmContentProtectionChange}
            >
              Confirm
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
