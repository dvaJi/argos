import { afterEach, beforeEach, describe, expect, test, vi } from "bun:test";
import { TerminalController } from "./controller";
import type { TerminalState } from "./controller";
import type { ScreenMessage } from "./protocol";

type Listener = (name: string, payload: any) => void;

/** A fake daemon: terminals with scrollback, routes, events and connection status. */
function setup(
  options: {
    running?: Array<{ terminalId: string; cwd: string; exitStatus?: { exitCode: number | null } }>;
    owned?: Array<string>;
  } = {},
) {
  /** When set, `terminal.kill` fails with this message. */
  let killError: string | null = null;
  let owned = options.owned ?? (options.running ?? []).map((terminal) => terminal.terminalId);
  const calls: Array<{ route: string; input: any }> = [];
  const listeners = new Set<Listener>();
  const statusListeners = new Set<(status: string) => void>();
  const scrollback = new Map<string, { buffer: string; seq: number }>();
  let created = 0;
  const client = {
    route: async (route: string, input: any = {}) => {
      calls.push({ route, input });
      switch (route) {
        case "terminal.list":
          return {
            terminals: (options.running ?? []).map((terminal) => ({
              shell: "/bin/zsh",
              exitStatus: null,
              ...terminal,
            })),
          };
        case "terminal.create":
          created += 1;
          return { terminalId: `t${created}`, shell: "/bin/bash", cwd: input.cwd };
        case "terminal.attach": {
          const state = scrollback.get(input.terminalId) ?? { buffer: "", seq: 0 };
          return { terminalId: input.terminalId, ...state, exitStatus: null };
        }
        case "terminal.kill":
          if (killError) {
            throw new Error(killError);
          }
          return {};
        default:
          return {};
      }
    },
    subscribe: () => () => undefined,
    onEvent: (listener: Listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onStatus: (listener: (status: string) => void) => {
      statusListeners.add(listener);
      return () => statusListeners.delete(listener);
    },
  };
  const states: Array<TerminalState> = [];
  const controller = new TerminalController({
    client: client as never,
    cwd: "/repo",
    onChange: (state) => states.push(state),
    openUrl: () => true,
    copyText: () => undefined,
    readClipboard: async () => "pasted",
    saveFontSize: () => undefined,
    ownedShells: {
      load: () => owned,
      save: (ids) => {
        owned = ids;
      },
    },
  });
  const posted: Array<ScreenMessage> = [];
  controller.setView({ postMessage: (raw) => posted.push(JSON.parse(raw) as ScreenMessage) });
  const emit = (name: string, payload: unknown) => {
    for (const listener of listeners) {
      listener(name, payload);
    }
  };
  const output = () =>
    posted.flatMap((message) =>
      message.type === "output" ? message.chunks : message.type === "reset" ? ["|reset|"] : [],
    );
  /** Lets the fake routes answer and the output batch go out. */
  const settle = async () => {
    for (let index = 0; index < 10; index += 1) {
      await Promise.resolve();
    }
    vi.advanceTimersByTime(200);
    for (let index = 0; index < 10; index += 1) {
      await Promise.resolve();
    }
  };
  const ready = async () => {
    controller.handleMessage(JSON.stringify({ type: "ready", cols: 100, rows: 30, fontSize: 12 }));
    await settle();
  };
  return {
    controller,
    calls,
    emit,
    posted,
    output,
    settle,
    ready,
    scrollback,
    states,
    owned: () => owned,
    killed: () => calls.flatMap((call) => (call.route === "terminal.kill" ? [call.input.terminalId] : [])),
    failKills: (error: string | null) => {
      killError = error;
    },
    goOnline: () => {
      for (const listener of statusListeners) {
        listener("online");
      }
    },
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("TerminalController", () => {
  test("starts a shell at the page's size when the folder has none, then shows its output", async () => {
    const { controller, calls, emit, output, settle, ready } = setup();
    await ready();
    expect(calls.find((call) => call.route === "terminal.create")?.input).toEqual({
      cwd: "/repo",
      cols: 100,
      rows: 30,
    });
    expect(controller.current.activeId).toBe("t1");
    emit("terminal.output", { terminalId: "t1", seq: 1, data: "aGk=" });
    emit("terminal.output", { terminalId: "other", seq: 1, data: "eA==" });
    await settle();
    expect(output()).toEqual(["|reset|", "aGk="]);
  });

  test("reattaches to the newest running shell in the folder and replays its scrollback", async () => {
    const { controller, calls, output, scrollback, ready } = setup({
      running: [
        { terminalId: "old", cwd: "/repo" },
        { terminalId: "elsewhere", cwd: "/other" },
        { terminalId: "new", cwd: "/repo/" },
      ],
    });
    scrollback.set("new", { buffer: "c2Nyb2xs", seq: 7 });
    await ready();
    expect(calls.some((call) => call.route === "terminal.create")).toBe(false);
    expect(controller.current.shells.map((shell) => shell.terminalId)).toEqual(["old", "new"]);
    expect(controller.current.activeId).toBe("new");
    expect(output()).toEqual(["|reset|", "c2Nyb2xs"]);
  });

  test("leaves another client's shell in the folder alone and forgets shells the server lost", async () => {
    const { controller, calls, ready, owned } = setup({
      running: [{ terminalId: "desktop", cwd: "/repo" }],
      owned: ["gone"],
    });
    await ready();
    expect(calls.some((call) => call.route === "terminal.attach" && call.input.terminalId === "desktop")).toBe(false);
    expect(calls.some((call) => call.input?.terminalId === "desktop")).toBe(false);
    expect(controller.current.shells.map((shell) => shell.terminalId)).toEqual(["t1"]);
    expect(owned()).toEqual(["t1"]);
    await controller.close("t1");
    expect(owned()).toEqual([]);
  });

  test("a missed output event replays from the scrollback instead of losing text", async () => {
    const { emit, output, scrollback, settle, ready } = setup();
    await ready();
    emit("terminal.output", { terminalId: "t1", seq: 1, data: "YQ==" });
    scrollback.set("t1", { buffer: "YWJj", seq: 3 });
    emit("terminal.output", { terminalId: "t1", seq: 3, data: "Yw==" }); // seq 2 never came
    await settle();
    // "YQ==" was still waiting for its frame: the replay (which holds it) replaces it.
    expect(output()).toEqual(["|reset|", "|reset|", "YWJj"]);
    // Output the replay already holds is not written twice.
    emit("terminal.output", { terminalId: "t1", seq: 3, data: "Yw==" });
    emit("terminal.output", { terminalId: "t1", seq: 4, data: "ZA==" });
    await settle();
    expect(output()).toEqual(["|reset|", "|reset|", "YWJj", "ZA=="]);
  });

  test("replays after a reconnect, and sends keys in order to the active shell", async () => {
    const { calls, output, scrollback, settle, ready, goOnline, controller } = setup();
    await ready();
    scrollback.set("t1", { buffer: "YWZ0ZXI=", seq: 9 });
    goOnline();
    await settle();
    expect(output().at(-1)).toBe("YWZ0ZXI=");
    controller.handleMessage(JSON.stringify({ type: "input", data: "l" }));
    controller.handleMessage(JSON.stringify({ type: "input", data: "s" }));
    await settle();
    expect(calls.filter((call) => call.route === "terminal.input").map((call) => call.input)).toEqual([
      { terminalId: "t1", data: "l" },
      { terminalId: "t1", data: "s" },
    ]);
  });

  test("follows resizes, marks an ended shell, and closes ended shells on leaving", async () => {
    const { controller, calls, emit, posted, settle, ready } = setup();
    await ready();
    controller.handleMessage(JSON.stringify({ type: "resize", cols: 60, rows: 20 }));
    controller.handleMessage(JSON.stringify({ type: "resize", cols: 61, rows: 20 }));
    await settle();
    const resizes = calls.filter((call) => call.route === "terminal.resize").map((call) => call.input);
    expect(resizes.at(-1)).toEqual({ terminalId: "t1", cols: 61, rows: 20 });
    expect(resizes.filter((input) => input.cols === 60)).toEqual([]);

    emit("terminal.exit", { terminalId: "t1", exitCode: 0 });
    expect(controller.current.shells[0]).toEqual(expect.objectContaining({ exited: true, exitCode: 0 }));
    expect(posted.at(-1)).toEqual({ type: "enabled", enabled: false });
    controller.dispose();
    await settle();
    expect(calls.filter((call) => call.route === "terminal.kill").map((call) => call.input)).toEqual([
      { terminalId: "t1" },
    ]);
  });

  test("closing the last shell reports it, and paste reads the clipboard into the page", async () => {
    const { controller, posted, settle, ready } = setup();
    await ready();
    controller.handleMessage(JSON.stringify({ type: "pasteRequest" }));
    await settle();
    expect(posted.at(-1)).toEqual({ type: "paste", text: "pasted" });
    expect(await controller.close("t1")).toBe(true);
    expect(controller.current.activeId).toBeNull();
  });

  test("opens input only after a replay, but before a new shell's first output", async () => {
    const { controller, posted, scrollback, settle, ready } = setup({ running: [{ terminalId: "a", cwd: "/repo" }] });
    const order = () =>
      posted.map((message) =>
        message.type === "enabled" ? `enabled:${message.enabled}` : message.type === "output" ? "output" : message.type,
      );
    scrollback.set("a", { buffer: "G1s2bg==", seq: 3 }); // ESC[6n
    await ready();
    expect(order()).toEqual(["enabled:false", "reset", "output", "enabled:true"]);

    posted.length = 0;
    scrollback.set("t1", { buffer: "G1s2bg==", seq: 1 });
    await controller.newShell();
    await settle();
    expect(order()).toEqual(["enabled:false", "reset", "enabled:true", "output"]);

    // Its queries are answered now: showing it again is a replay.
    controller.select("a");
    await settle();
    posted.length = 0;
    controller.select("t1");
    await settle();
    expect(order()).toEqual(["enabled:false", "reset", "output", "enabled:true"]);
  });

  test("notices a shell that ends in another tab and closes it on leaving", async () => {
    const { controller, emit, killed, owned, posted, settle, ready } = setup({
      running: [
        { terminalId: "back", cwd: "/repo" },
        { terminalId: "front", cwd: "/repo" },
      ],
    });
    await ready();
    posted.length = 0;
    emit("terminal.exit", { terminalId: "back", exitCode: 1 });
    expect(controller.current.shells.map((shell) => shell.exited)).toEqual([true, false]);
    expect(posted).toEqual([]); // the shown shell still takes input
    controller.dispose();
    await settle();
    expect(killed()).toEqual(["back"]);
    expect(owned()).toEqual(["front"]);
  });

  test("closes owned shells that ended while the screen was closed, and no one else's", async () => {
    const exitStatus = { exitCode: 0 };
    const { controller, killed, owned, ready } = setup({
      running: [
        { terminalId: "ended", cwd: "/repo", exitStatus },
        { terminalId: "elsewhere", cwd: "/other", exitStatus },
        { terminalId: "desktop", cwd: "/repo", exitStatus },
        { terminalId: "live", cwd: "/repo" },
      ],
      owned: ["ended", "elsewhere", "live"],
    });
    await ready();
    expect(killed()).toEqual(["ended", "elsewhere"]);
    expect(owned()).toEqual(["live"]);
    expect(controller.current.shells.map((shell) => shell.terminalId)).toEqual(["live"]);
  });

  test("a failed close keeps the tab and the saved shell, and can be retried", async () => {
    const { controller, failKills, killed, owned, ready } = setup();
    await ready();
    failKills("offline");
    expect(await controller.close("t1")).toBe(false);
    expect(controller.current.error).toContain("offline");
    expect(controller.current.activeId).toBe("t1");
    expect(controller.current.shells).toHaveLength(1);
    expect(owned()).toEqual(["t1"]);

    failKills(null);
    const [first, doubleTap] = await Promise.all([controller.close("t1"), controller.close("t1")]);
    expect([first, doubleTap]).toEqual([true, false]);
    expect(killed()).toEqual(["t1", "t1"]);
    expect(controller.current.error).toBeNull();
    expect(controller.current.shells).toEqual([]);
    expect(owned()).toEqual([]);
  });

  test("a shell the server no longer has can be closed", async () => {
    const { controller, failKills, owned, ready } = setup();
    await ready();
    failKills("Unknown terminal: t1");
    expect(await controller.close("t1")).toBe(true);
    expect(owned()).toEqual([]);
  });

  test("leaving while a shell closes doesn't follow another one or report the last one closed", async () => {
    const { controller, calls, ready } = setup({
      running: [
        { terminalId: "a", cwd: "/repo" },
        { terminalId: "b", cwd: "/repo" },
      ],
    });
    await ready();
    const closing = controller.close("b");
    controller.dispose();
    expect(await closing).toBe(false);
    expect(calls.some((call) => call.route === "terminal.attach" && call.input.terminalId === "a")).toBe(false);
  });
});
