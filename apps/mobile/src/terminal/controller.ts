// The Terminal screen's logic, kept out of React: shells in a project folder on the server,
// the one shown in the page (xterm.js in the WebView), and the traffic between them.
import type { ArgosClient } from "../lib/argos";
import {
  attachTerminal,
  createTerminal,
  killTerminal,
  listTerminals,
  resizeTerminal,
  sendTerminalInput,
  TERMINAL_EVENTS,
} from "../lib/terminal";
import { InputQueue } from "./inputQueue";
import { parsePageMessage } from "./protocol";
import type { ScreenMessage } from "./protocol";

/** A shell on the server in this project folder. Shells outlive the screen until closed. */
export type Shell = { terminalId: string; shell: string; exited: boolean; exitCode: number | null };

export type TerminalState = {
  shells: Array<Shell>;
  activeId: string | null;
  /** Progress, such as "Starting a shell…"; null once a shell shows. */
  status: string | null;
  error: string | null;
  pageReady: boolean;
};

export const INITIAL_TERMINAL_STATE: TerminalState = {
  shells: [],
  activeId: null,
  status: "Starting a shell…",
  error: null,
  pageReady: false,
};

type Client = Pick<ArgosClient, "route" | "subscribe" | "onEvent" | "onStatus">;

export type TerminalDeps = {
  client: Client;
  cwd: string;
  onChange: (state: TerminalState) => void;
  openUrl: (url: string) => boolean;
  copyText: (text: string) => void;
  readClipboard: () => Promise<string | null>;
  saveFontSize: (size: number) => void;
  /**
   * The shells this phone started on the server. Only these are picked up again: a desktop
   * terminal in the same folder must not be resized or closed from here.
   */
  ownedShells: { load: () => Array<string>; save: (ids: Array<string>) => void };
};

/** The page that shows the terminal (the WebView). */
export type TerminalView = { postMessage(message: string): void };

/** How long output is gathered before it goes to the page: about a frame. */
const OUTPUT_BATCH_MS = 16;
/** Resizes settle while the keyboard animates or a pinch continues. */
const RESIZE_DEBOUNCE_MS = 120;

/** The daemon's grid limits (terminal.routes.ts). */
const gridSize = (cols: number, rows: number) => ({
  cols: Math.min(500, Math.max(2, Math.floor(cols))),
  rows: Math.min(300, Math.max(2, Math.floor(rows))),
});
const sameDir = (a: string, b: string) => a.replace(/[\\/]+$/, "") === b.replace(/[\\/]+$/, "");
const message = (error: unknown, fallback: string) => (error instanceof Error ? error.message : fallback);

export class TerminalController {
  private state: TerminalState = INITIAL_TERMINAL_STATE;
  private view: TerminalView | null = null;
  private size = { cols: 80, rows: 24 };
  private output: Array<string> = [];
  private outputTimer: ReturnType<typeof setTimeout> | null = null;
  private resizeTimer: ReturnType<typeof setTimeout> | null = null;
  /** Stops following the active shell's output. */
  private unfollow: (() => void) | null = null;
  /** Stops listening for shells that end. */
  private unwatch: (() => void) | null = null;
  /** Shells just started: the terminal queries in their output have no answer yet. */
  private readonly unanswered = new Set<string>();
  /** Shells being closed, waiting for the server. */
  private readonly closing = new Set<string>();
  private disposed = false;
  private readonly input: InputQueue;

  constructor(private readonly deps: TerminalDeps) {
    this.input = new InputQueue(
      async (data) => {
        const terminalId = this.state.activeId;
        if (terminalId) {
          await sendTerminalInput(deps.client, terminalId, data);
        }
      },
      (error) => this.update({ error: message(error, "Couldn't send that to the shell.") }),
    );
  }

  get current(): TerminalState {
    return this.state;
  }

  /** The WebView, from its ref. */
  readonly setView = (view: TerminalView | null): void => {
    this.view = view;
  };

  /** A message from the page (the WebView's `onMessage`). */
  readonly handleMessage = (raw: string): void => {
    const parsed = parsePageMessage(raw);
    if (!parsed || this.disposed) {
      return;
    }
    switch (parsed.type) {
      case "ready":
        this.size = gridSize(parsed.cols, parsed.rows);
        if (this.state.pageReady) {
          // The page reloaded: show the active shell again.
          if (this.state.activeId) {
            this.follow(this.state.activeId);
          }
        } else {
          this.update({ pageReady: true });
          void this.start();
        }
        break;
      case "resize":
        this.size = gridSize(parsed.cols, parsed.rows);
        if (this.resizeTimer) {
          clearTimeout(this.resizeTimer);
        }
        this.resizeTimer = setTimeout(() => this.sendResize(), RESIZE_DEBOUNCE_MS);
        break;
      case "input":
        this.input.write(parsed.data);
        break;
      case "fontSize":
        this.deps.saveFontSize(parsed.fontSize);
        break;
      case "link":
        if (!this.deps.openUrl(parsed.url)) {
          this.update({ error: `Couldn't open ${parsed.url}` });
        }
        break;
      case "copy":
        this.deps.copyText(parsed.text);
        break;
      case "pasteRequest":
        this.deps
          .readClipboard()
          .then((text) => {
            if (text) {
              this.post({ type: "paste", text });
            }
          })
          .catch((error: unknown) => this.update({ error: message(error, "Couldn't read the clipboard.") }));
        break;
    }
  };

  /** Starts another shell in the folder and shows it. */
  async newShell(): Promise<void> {
    this.update({ status: "Starting a shell…", error: null });
    try {
      const created = await createTerminal(this.deps.client, this.deps.cwd, this.size);
      this.deps.ownedShells.save([...this.deps.ownedShells.load(), created.terminalId]);
      if (this.disposed) {
        return;
      }
      this.update({
        shells: [
          ...this.state.shells,
          { terminalId: created.terminalId, shell: created.shell, exited: false, exitCode: null },
        ],
      });
      this.unanswered.add(created.terminalId);
      this.follow(created.terminalId);
    } catch (error) {
      this.update({ status: null, error: message(error, "Couldn't start a shell on the server.") });
    }
  }

  select(terminalId: string): void {
    if (terminalId !== this.state.activeId) {
      this.follow(terminalId);
    }
  }

  /**
   * Ends a shell. Its tab goes once the server has ended it; on a failure the tab stays, to try
   * again. Returns true when the last shell was closed.
   */
  async close(terminalId: string): Promise<boolean> {
    if (this.closing.has(terminalId)) {
      return false;
    }
    this.closing.add(terminalId);
    this.update({ error: null });
    try {
      await this.kill(terminalId);
    } catch (error) {
      this.update({ error: `Couldn't close the shell. ${message(error, "Try again.")}` });
      return false;
    } finally {
      this.closing.delete(terminalId);
    }
    if (this.disposed) {
      return false;
    }
    const shells = this.state.shells.filter((shell) => shell.terminalId !== terminalId);
    this.update({ shells });
    if (terminalId === this.state.activeId) {
      this.unfollow?.();
      this.unfollow = null;
      this.update({ activeId: null });
      const next = shells.at(-1);
      if (next) {
        this.follow(next.terminalId);
      }
    }
    return shells.length === 0;
  }

  /** Leaves the screen: running shells stay on the server, ended ones are closed. */
  dispose(): void {
    this.disposed = true;
    this.unfollow?.();
    this.unfollow = null;
    this.unwatch?.();
    this.unwatch = null;
    this.input.clear();
    for (const timer of [this.outputTimer, this.resizeTimer]) {
      if (timer) {
        clearTimeout(timer);
      }
    }
    for (const shell of this.state.shells) {
      if (shell.exited) {
        this.closeEnded(shell.terminalId);
      }
    }
  }

  // ---- internals ---------------------------------------------------------------------------

  private update(patch: Partial<TerminalState>): void {
    if (this.disposed) {
      return;
    }
    this.state = { ...this.state, ...patch };
    this.deps.onChange(this.state);
  }

  private post(screenMessage: ScreenMessage): void {
    this.view?.postMessage(JSON.stringify(screenMessage));
  }

  /** Ends a shell on the server, then forgets it. Throws when the server didn't confirm. */
  private async kill(terminalId: string): Promise<void> {
    try {
      await killTerminal(this.deps.client, terminalId);
    } catch (error) {
      // The server no longer has it (ended elsewhere, or the server restarted): that's closed.
      if (!message(error, "").startsWith("Unknown terminal")) {
        throw error;
      }
    }
    this.deps.ownedShells.save(this.deps.ownedShells.load().filter((id) => id !== terminalId));
  }

  /** The server keeps an ended shell and its output until it's closed. A failure is retried on the next visit. */
  private closeEnded(terminalId: string): void {
    this.kill(terminalId).catch((error: unknown) => console.warn("[terminal] closing an ended shell failed", error));
  }

  /** Notices any tab's shell ending, shown or not. */
  private watchExits(): void {
    const unsubscribe = this.deps.client.subscribe(TERMINAL_EVENTS);
    const offEvents = this.deps.client.onEvent((event, payload) => {
      if (event !== "terminal.exit" || !payload) {
        return;
      }
      this.markExited(payload.terminalId, payload.exitCode ?? null);
      if (payload.terminalId === this.state.activeId) {
        this.post({ type: "enabled", enabled: false });
      }
    });
    this.unwatch = () => {
      offEvents();
      unsubscribe();
    };
  }

  /** Picks up this folder's running shells (newest shown), or starts one. */
  private async start(): Promise<void> {
    this.watchExits();
    try {
      const all = await listTerminals(this.deps.client);
      // Forget shells the server no longer has (ended, or the server restarted).
      const owned = this.deps.ownedShells.load().filter((id) => all.some((terminal) => terminal.terminalId === id));
      this.deps.ownedShells.save(owned);
      // Shells that ended while nobody was looking, in any folder.
      for (const terminal of all) {
        if (terminal.exitStatus !== null && owned.includes(terminal.terminalId)) {
          this.closeEnded(terminal.terminalId);
        }
      }
      const running = all.filter(
        (terminal) =>
          owned.includes(terminal.terminalId) && sameDir(terminal.cwd, this.deps.cwd) && terminal.exitStatus === null,
      );
      if (this.disposed) {
        return;
      }
      const newest = running.at(-1);
      if (!newest) {
        await this.newShell();
        return;
      }
      this.update({
        shells: running.map((terminal) => ({
          terminalId: terminal.terminalId,
          shell: terminal.shell,
          exited: false,
          exitCode: null,
        })),
      });
      this.follow(newest.terminalId);
    } catch (error) {
      this.update({ status: null, error: message(error, "Couldn't reach the server's shells.") });
    }
  }

  private writeOutput(data: string): void {
    if (!data) {
      return;
    }
    this.output.push(data);
    this.outputTimer ??= setTimeout(() => this.flushOutput(), OUTPUT_BATCH_MS);
  }

  private flushOutput(): void {
    if (this.outputTimer) {
      clearTimeout(this.outputTimer);
      this.outputTimer = null;
    }
    const chunks = this.output;
    this.output = [];
    if (chunks.length > 0) {
      this.post({ type: "output", chunks });
    }
  }

  private dropOutput(): void {
    if (this.outputTimer) {
      clearTimeout(this.outputTimer);
      this.outputTimer = null;
    }
    this.output = [];
  }

  private sendResize(): void {
    this.resizeTimer = null;
    const terminalId = this.state.activeId;
    if (!terminalId) {
      return;
    }
    resizeTerminal(this.deps.client, terminalId, this.size).catch((error: unknown) =>
      console.warn("[terminal] resize failed", error),
    );
  }

  private markExited(terminalId: string, exitCode: number | null): void {
    this.update({
      shells: this.state.shells.map((shell) =>
        shell.terminalId === terminalId ? { ...shell, exited: true, exitCode } : shell,
      ),
    });
  }

  /**
   * Shows a shell: replays its scrollback into a cleared page, then follows live output.
   * Output events carry a seq; a gap (a dropped event) or a reconnect replays again.
   */
  private follow(terminalId: string): void {
    this.unfollow?.();
    this.input.clear();
    this.dropOutput();
    this.update({ activeId: terminalId, error: null });
    const { client } = this.deps;
    let closed = false;
    // Each (re)attach gets a number; answers from an older one are ignored.
    let generation = 0;
    let lastSeq: number | null = null;
    let early: Array<{ seq: number; data: string }> = [];

    const attach = async () => {
      generation += 1;
      const mine = generation;
      lastSeq = null;
      early = [];
      this.post({ type: "enabled", enabled: false });
      const attached = await attachTerminal(client, terminalId);
      if (closed || mine !== generation) {
        return;
      }
      this.dropOutput();
      this.post({ type: "reset" });
      // Replayed output may hold terminal queries that were answered long ago: input opens only
      // after it. A new shell still waits for its answers, so there input opens first.
      const opensFirst = this.unanswered.delete(terminalId);
      if (!attached.exitStatus && opensFirst) {
        this.post({ type: "enabled", enabled: true });
      }
      this.writeOutput(attached.buffer);
      if (!attached.exitStatus && !opensFirst) {
        this.flushOutput();
        this.post({ type: "enabled", enabled: true });
      }
      lastSeq = attached.seq;
      for (const event of early.toSorted((a, b) => a.seq - b.seq)) {
        if (event.seq > attached.seq) {
          lastSeq = event.seq;
          this.writeOutput(event.data);
        }
      }
      early = [];
      this.update({ status: null });
      if (attached.exitStatus) {
        this.markExited(terminalId, attached.exitStatus.exitCode);
      } else {
        this.sendResize();
      }
    };
    const reattach = () => {
      attach().catch((error: unknown) => {
        if (!closed) {
          this.update({ status: null, error: message(error, "Lost the shell; it comes back when you reconnect.") });
        }
      });
    };

    const offEvents = client.onEvent((event, payload) => {
      if (closed || !payload || payload.terminalId !== terminalId) {
        return;
      }
      if (event === "terminal.output") {
        if (lastSeq === null) {
          early.push({ seq: payload.seq, data: payload.data });
        } else if (payload.seq > lastSeq + 1) {
          reattach();
        } else if (payload.seq > lastSeq) {
          lastSeq = payload.seq;
          this.writeOutput(payload.data);
        }
      }
    });
    // Events sent while offline are gone: replay once the connection is back.
    const offStatus = client.onStatus((status) => {
      if (status === "online") {
        reattach();
      }
    });
    this.unfollow = () => {
      closed = true;
      offEvents();
      offStatus();
    };
    reattach();
  }
}
