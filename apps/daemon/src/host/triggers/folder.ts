import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { watch } from "chokidar";
import type { FSWatcher } from "chokidar";
import type { TriggerConfig } from "@argos/shared/triggers";
import type { TriggerSource, TriggerTypeDefinition } from "./types";

const COALESCE_MS = 1000;

function matchesPattern(name: string, pattern: string): boolean {
  if (pattern.includes("*")) {
    const suffix = pattern.slice(pattern.indexOf("*") + 1);
    return name.endsWith(suffix);
  }
  return name === pattern;
}

export const folderTrigger: TriggerTypeDefinition = {
  type: "folder",
  validate(config: TriggerConfig): TriggerConfig {
    const folder = config.path?.trim();
    if (!folder) {
      throw new Error("A folder trigger needs a path.");
    }
    if (!existsSync(folder) || !statSync(folder).isDirectory()) {
      throw new Error(`Folder does not exist: ${folder}`);
    }
    return { ...config, path: folder, pattern: config.pattern?.trim() || undefined };
  },
  create(config: TriggerConfig, context): TriggerSource {
    let watcher: FSWatcher | null = null;
    let pending: { files: Array<string>; timer: ReturnType<typeof setTimeout> } | null = null;

    const clearPending = () => {
      if (pending) {
        clearTimeout(pending.timer);
        pending = null;
      }
    };

    const queue = (filePath: string) => {
      const absolute = path.resolve(filePath);
      if (pending) {
        if (!pending.files.includes(absolute)) {
          pending.files.push(absolute);
        }
        return;
      }
      const next: { files: Array<string>; timer: ReturnType<typeof setTimeout> } = {
        files: [absolute],
        timer: setTimeout(() => {
          pending = null;
          if (next.files.length === 1) {
            context.emit({
              type: "added",
              payload: { kind: "file", path: next.files[0], name: path.basename(next.files[0]) },
            });
            return;
          }
          context.emit({
            type: "added",
            payload: {
              kind: "files",
              paths: next.files,
              names: next.files.map((file) => path.basename(file)),
            },
          });
        }, COALESCE_MS),
      };
      pending = next;
    };

    return {
      async start() {
        const folder = config.path!;
        watcher = watch(folder, {
          ignoreInitial: true,
          followSymlinks: false,
          awaitWriteFinish: { stabilityThreshold: 250, pollInterval: 100 },
        });
        watcher.on("add", (filePath) => {
          if (config.pattern && !matchesPattern(path.basename(filePath), config.pattern)) {
            return;
          }
          queue(filePath);
        });
        watcher.on("error", (error) => {
          context.setStatus({ lastError: error instanceof Error ? error.message : String(error) });
        });
      },
      async stop() {
        clearPending();
        if (watcher) {
          await watcher.close();
          watcher = null;
        }
      },
    };
  },
};
