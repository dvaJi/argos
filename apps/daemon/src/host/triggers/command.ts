import { existsSync, statSync } from "node:fs";
import type { TriggerConfig } from "@argos/shared/triggers";
import type { TriggerSource, TriggerTypeDefinition } from "./types";
import { commandEnv, lineDiff, parseDuration, splitCommandLine, truncate } from "./util";

const MAX_OUTPUT = 200_000;
const MAX_BACKOFF_MS = 15 * 60_000;
const MAX_LINES_PER_MINUTE = 120;

/**
 * Reads a child pipe to the end, keeping at most `limit` characters. It keeps
 * draining past the limit: cancelling the reader would close the pipe and the
 * child would die with EPIPE/SIGPIPE on its next write.
 */
async function readAll(stream: ReadableStream<Uint8Array>, limit: number): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = "";
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) {
      break;
    }
    if (text.length < limit) {
      text += decoder.decode(chunk.value, { stream: true });
    }
  }
  if (text.length < limit) {
    text += decoder.decode();
  }
  return text.length > limit ? text.slice(0, limit) : text;
}

const FOLLOW_MIN_RESTART_MS = 1000;
const FOLLOW_MAX_RESTART_MS = 5 * 60_000;
/** A follow process that ran at least this long resets the restart backoff. */
const FOLLOW_HEALTHY_MS = 60_000;

export const commandTrigger: TriggerTypeDefinition = {
  type: "command",
  ownerOnly: true,
  validate(config: TriggerConfig): TriggerConfig {
    const command = config.command?.trim();
    if (!command) {
      throw new Error("A command trigger needs a command line.");
    }
    const cwd = config.cwd?.trim();
    if (cwd && (!existsSync(cwd) || !statSync(cwd).isDirectory())) {
      throw new Error(`Working directory does not exist: ${cwd}`);
    }
    if (config.match) {
      new RegExp(config.match);
    }
    if (splitCommandLine(command).length === 0) {
      throw new Error("The command line is empty.");
    }
    return {
      ...config,
      command,
      cwd: cwd || undefined,
      every: config.every?.trim() || "1m",
      timeout: config.timeout?.trim() || "30s",
      match: config.match || undefined,
    };
  },
  create(config: TriggerConfig, context): TriggerSource {
    const baseInterval = parseDuration(config.every, 60_000, 5000);
    const timeout = parseDuration(config.timeout, 30_000, 1000);
    const cwd = config.cwd ?? context.dataDir;
    const argv = splitCommandLine(config.command!);
    let timer: ReturnType<typeof setTimeout> | null = null;
    let stopped = false;
    let running: ReturnType<typeof Bun.spawn> | null = null;
    let failures = 0;
    let lastError: string | null = null;

    const setError = (message: string | null) => {
      if (message !== lastError) {
        lastError = message;
        context.setStatus({ lastError: message });
      }
    };

    const runOnce = async (): Promise<{ code: number; output: string }> => {
      const proc = Bun.spawn(argv, {
        cwd,
        env: { ...commandEnv(), PWD: cwd },
        stdout: "pipe",
        stderr: "pipe",
        stdin: "ignore",
      });
      running = proc;
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        try {
          proc.kill();
        } catch {
          // already exited
        }
      }, timeout);
      try {
        const { stdout, stderr, code } = await Promise.allKeyed({
          stdout: readAll(proc.stdout as ReadableStream<Uint8Array>, MAX_OUTPUT),
          stderr: readAll(proc.stderr as ReadableStream<Uint8Array>, 20_000),
          code: proc.exited,
        });
        if (timedOut) {
          throw new Error(`Command timed out after ${timeout} ms.`);
        }
        return { code, output: stdout + (stderr ? `\n${stderr}` : "") };
      } finally {
        clearTimeout(timer);
        running = null;
      }
    };

    const poll = async () => {
      if (stopped) {
        return;
      }
      try {
        const result = await runOnce();
        if (stopped) {
          // Stopped or edited while running: the output is partial and the state belongs to the new config.
          return;
        }
        const previous = context.state.get<string>("output") ?? "";
        const previousValue = context.state.get<string>("value") ?? "";
        const hadBaseline = context.state.get<boolean>("baseline") === true;
        const previousCode = context.state.get<number>("code");
        const watched = config.match ? extractMatch(result.output, config.match) : result.output;
        context.state.set("output", result.output);
        context.state.set("code", result.code);
        context.state.set("value", watched ?? "");
        if (!hadBaseline) {
          context.state.set("baseline", true);
        } else if (watched !== undefined && watched !== previousValue) {
          const diff = lineDiff(previous, result.output);
          context.emit({
            type: "changed",
            payload: {
              command: config.command,
              code: result.code,
              previousCode,
              value: truncate(watched, 20_000),
              added: diff.added,
              removed: diff.removed,
            },
          });
        }
        failures = 0;
        setError(null);
      } catch (error) {
        if (stopped) {
          return;
        }
        failures += 1;
        setError(error instanceof Error ? error.message : String(error));
      }
      if (stopped) {
        return;
      }
      const delay = Math.min(baseInterval * 2 ** Math.min(failures, 5), Math.max(MAX_BACKOFF_MS, baseInterval));
      timer = setTimeout(() => void poll(), delay);
    };

    let restartMs = FOLLOW_MIN_RESTART_MS;

    const follow = async () => {
      if (stopped) {
        return;
      }
      const startedAt = Date.now();
      const proc = Bun.spawn(argv, {
        cwd,
        env: { ...commandEnv(), PWD: cwd },
        stdout: "pipe",
        stderr: "pipe",
        stdin: "ignore",
      });
      running = proc;
      let rateStart = Date.now();
      let rateCount = 0;
      let dropped = 0;
      const decoder = new TextDecoder();
      let buffer = "";
      const handle = (chunk: string) => {
        buffer += chunk;
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          if (!line) {
            continue;
          }
          const value = config.match ? extractMatch(line, config.match) : undefined;
          if (config.match && value === undefined) {
            continue;
          }
          const now = Date.now();
          if (now - rateStart >= 60_000) {
            rateStart = now;
            rateCount = 0;
          }
          rateCount += 1;
          if (rateCount > MAX_LINES_PER_MINUTE) {
            dropped += 1;
            continue;
          }
          if (lastError) {
            setError(null);
          }
          context.emit({
            type: "line",
            payload: { command: config.command, line: truncate(line, 4000), value, dropped: dropped || undefined },
          });
          dropped = 0;
        }
      };
      let exitMessage = "";
      try {
        await Promise.all([
          (async () => {
            const reader = (proc.stdout as ReadableStream<Uint8Array>).getReader();
            while (!stopped) {
              const chunk = await reader.read();
              if (chunk.done) {
                break;
              }
              handle(decoder.decode(chunk.value, { stream: true }));
            }
          })(),
          readAll(proc.stderr as ReadableStream<Uint8Array>, 20_000),
        ]);
        const code = await proc.exited;
        if (stopped) {
          return;
        }
        exitMessage = `Exited with code ${code}.`;
      } catch (error) {
        if (stopped) {
          return;
        }
        exitMessage = error instanceof Error ? error.message : String(error);
      } finally {
        running = null;
      }
      // The process ended on its own (log rotated, tool exited): restart it with backoff.
      if (Date.now() - startedAt >= FOLLOW_HEALTHY_MS) {
        restartMs = FOLLOW_MIN_RESTART_MS;
      }
      setError(`${exitMessage} Restarting in ${Math.round(restartMs / 1000)}s.`);
      timer = setTimeout(() => void follow(), restartMs);
      restartMs = Math.min(restartMs * 2, FOLLOW_MAX_RESTART_MS);
    };

    const startFollow = () => {
      void follow().catch((error: unknown) => {
        if (stopped) {
          return;
        }
        setError(error instanceof Error ? error.message : String(error));
        timer = setTimeout(startFollow, restartMs);
        restartMs = Math.min(restartMs * 2, FOLLOW_MAX_RESTART_MS);
      });
    };

    return {
      async start() {
        stopped = false;
        if (config.follow) {
          startFollow();
          return;
        }
        void poll();
      },
      async stop() {
        stopped = true;
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        if (running) {
          try {
            running.kill();
          } catch {
            // already exited
          }
          running = null;
        }
      },
    };
  },
};

function extractMatch(text: string, pattern: string): string | undefined {
  try {
    const match = new RegExp(pattern).exec(text);
    return match ? (match[1] ?? match[0]) : undefined;
  } catch {
    return undefined;
  }
}
