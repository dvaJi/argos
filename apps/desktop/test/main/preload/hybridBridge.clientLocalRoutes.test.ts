import { describe, it, expect, vi } from "vitest";
import { HybridBridge } from "../../../src/preload/hybridBridge";

describe("HybridBridge client-local routes", () => {
  it("answers device.getInfo from this machine even when a remote daemon is active", async () => {
    const ipcBridge = {
      invoke: vi.fn<(route: string, input: unknown) => Promise<unknown>>(async () => ({
        info: { platform: "win32" },
      })),
      on: vi.fn<() => () => void>(() => () => {}),
    };
    const wsInvoke = vi.fn<(route: string, input: unknown) => Promise<unknown>>(async () => ({
      info: { platform: "linux" },
    }));
    const bridge = new HybridBridge(ipcBridge as any);
    bridge.setWsBridge(
      {
        getUrl: () => "ws://remote:1/api/v1/events",
        isConnected: () => true,
        onConnectionStateChange: () => () => {},
        invoke: wsInvoke,
        close: vi.fn<() => void>(),
      } as any,
      "remote",
    );

    const result = await bridge.invoke("device.getInfo", {});

    expect(result).toEqual({ info: { platform: "win32" } });
    expect(ipcBridge.invoke).toHaveBeenCalledWith("device.getInfo", {});
    expect(wsInvoke).not.toHaveBeenCalled();
  });
});
