import { cn } from "#shadcn/lib/utils";
import { useState, useEffect, useRef } from "react";
import { createDeviceClient } from "#api/DeviceClient";
import { createWindowClient } from "#api/WindowClient";
import { Button } from "#shadcn/components/ui/button";
import { useLanguageStore } from "#/stores/language";
import { useUpgradeStore } from "#/stores/upgrade";
import { refreshUpdates, rowHasUpdates, useUpdateCenter } from "#/stores/updateCenter";
import { IssueReportDialog } from "./report/IssueReportDialog";
import UpdateDialog from "./UpdateDialog";
import MaximizeIcon from "./icons/MaximizeIcon";
import RestoreIcon from "./icons/RestoreIcon";
import CloseIcon from "./icons/CloseIcon";
import MinimizeIcon from "./icons/MinimizeIcon";
import { isBrowserMode } from "#api/runtimeKind";
const windowClient = createWindowClient();
const deviceClient = createDeviceClient();
export default function AppBar() {
  const langStore = useLanguageStore();
  const upgrade = useUpgradeStore();
  const [isMacOS, setIsMacOS] = useState<boolean | null>(null);
  const [isWindows, setIsWindows] = useState<boolean | null>(null);
  const [isMaximized, setIsMaximized] = useState(false);
  const [isFullscreened, setIsFullscreened] = useState(false);
  const routeName = window.location.pathname;
  const isBrowser = isBrowserMode();
  const updateCenter = useUpdateCenter();
  const [updateDialogOpen, setUpdateDialogOpen] = useState(false);
  const updatesAvailable = updateCenter.rows.some(rowHasUpdates);
  // Only when something can actually be updated (this app, a remote machine or an agent).
  const showUpdateButton = routeName !== "/welcome" && (updatesAvailable || updateCenter.running);
  const minimizeWindow = () => {
    void windowClient.minimizeCurrent();
  };
  const toggleMaximize = () => {
    void windowClient.toggleMaximizeCurrent();
  };
  const closeWindow = () => {
    void windowClient.closeCurrent();
  };

  // Latest-value ref keeps the mount-only lifecycle effect below honest without
  // re-running it (and re-subscribing window listeners) on every store update.
  const upgradeRef = useRef(upgrade);
  useEffect(() => {
    upgradeRef.current = upgrade;
  }, [upgrade]);
  useEffect(() => {
    void upgradeRef.current.refreshStatus();
    // Let startup settle (ACP registry, remote connections) before the first check.
    const firstCheck = window.setTimeout(() => void refreshUpdates(), 10_000);
    const periodicCheck = window.setInterval(() => void refreshUpdates(), 60 * 60 * 1000);
    void deviceClient.getDeviceInfo().then((deviceInfo) => {
      setIsMacOS(deviceInfo.platform === "darwin");
      setIsWindows(deviceInfo.platform === "win32");
    });
    void windowClient.getCurrentState().then((state) => {
      setIsMaximized(state.isMaximized);
      setIsFullscreened(state.isFullScreen);
    });
    const stop = windowClient.onCurrentStateChanged((payload) => {
      setIsMaximized(payload.isMaximized);
      setIsFullscreened(payload.isFullScreen);
    });
    return () => {
      stop?.();
      window.clearTimeout(firstCheck);
      window.clearInterval(periodicCheck);
    };
  }, []);
  const roundedClass = !isFullscreened && isMacOS ? "" : " rounded-t-none";

  // Windows uses the native window controls overlay (caption buttons drawn by the OS over
  // the title bar). Only draw custom in-app buttons on Linux (frameless) and browser mode.
  // Gate on platform detection completing (null = still loading) so native Windows/macOS
  // renders don't flash custom controls before getDeviceInfo() resolves.
  const showCustomWindowButtons = isMacOS === false && isWindows === false;
  return (
    <div className={`flex flex-row h-9 min-h-9 relative overflow-hidden bg-sidebar${roundedClass}`} dir={langStore.dir}>
      <div className="h-full shrink-0 w-0 flex-1 flex select-none text-center text-sm font-medium flex-row items-center justify-start window-drag-region">
        {!isFullscreened && isMacOS && <div className="shrink-0 w-20 h-full window-drag-region" />}
        {showUpdateButton && (
          <Button
            variant="default"
            size="sm"
            className={cn(
              "window-no-drag-region shrink-0 h-5 rounded-full px-2 text-[10px] font-medium shadow-none",
              isMacOS ? "ml-2" : "ml-3",
            )}
            data-testid="appbar-update-button"
            disabled={upgrade.isRestarting}
            onClick={() => setUpdateDialogOpen(true)}
          >
            {upgrade.isRestarting ? "Restarting..." : updateCenter.running ? "Updating..." : "Update"}
          </Button>
        )}
        <UpdateDialog open={updateDialogOpen} onOpenChange={setUpdateDialogOpen} />
        <IssueReportDialog />
        <div className="flex-1" />

        {(showCustomWindowButtons || isBrowser) && (
          <Button
            className="window-no-drag-region shrink-0 w-12 bg-transparent shadow-none rounded-none hover:bg-card/80 text-xs font-medium text-foreground flex items-center justify-center transition-colors duration-200 group"
            title="Minimize"
            onClick={minimizeWindow}
          >
            <div className="h-3! w-3!">
              <MinimizeIcon />
            </div>
          </Button>
        )}
        {(showCustomWindowButtons || isBrowser) && (
          <Button
            className="window-no-drag-region shrink-0 w-12 bg-transparent shadow-none rounded-none hover:bg-card/80 text-xs font-medium text-foreground flex items-center justify-center transition-colors duration-200 group"
            title={isMaximized ? "Restore" : "Maximize"}
            onClick={toggleMaximize}
          >
            {!isMaximized && (
              <div className="h-3! w-3!">
                <MaximizeIcon />
              </div>
            )}
            {isMaximized && (
              <div className="h-3! w-3!">
                <RestoreIcon />
              </div>
            )}
          </Button>
        )}
        {(showCustomWindowButtons || isBrowser) && (
          <Button
            className="window-no-drag-region shrink-0 w-12 bg-transparent shadow-none rounded-none hover:bg-red-700/80 hover:text-white text-xs font-medium text-foreground flex items-center justify-center transition-colors duration-200 group"
            title="Close"
            onClick={closeWindow}
          >
            <div className="h-3! w-3!">
              <CloseIcon />
            </div>
          </Button>
        )}
      </div>
    </div>
  );
}
