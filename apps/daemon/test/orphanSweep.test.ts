import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "bun:test";
import {
  DAEMON_PROCESS_FILE,
  listProcesses,
  parsePosixProcesses,
  parseWindowsProcesses,
  selectOrphans,
  startProcessTracking,
} from "../src/host/orphanSweep";

const previous = { pid: 100, startedAt: 1_000_000, heartbeatAt: 1_060_000 };

describe("selectOrphans", () => {
  it("picks children of the dead daemon that started while it ran (Windows: by parent pid)", () => {
    const processes = [
      { pid: 201, ppid: 100, startedAt: 1_010_000 }, // agent it spawned
      { pid: 202, ppid: 100, startedAt: 2_000_000 }, // pid 100 reused later: not ours
      { pid: 203, ppid: 55, startedAt: 1_010_000 }, // unrelated
    ];
    expect(selectOrphans(previous, processes, 999, "win32")).toEqual([201]);
  });

  it("matches by process group on POSIX, where orphans are re-parented", () => {
    const processes = [
      { pid: 301, ppid: 1, pgid: 100, startedAt: 1_020_000 },
      { pid: 302, ppid: 1, pgid: 300, startedAt: 1_020_000 },
    ];
    expect(selectOrphans(previous, processes, 999, "linux")).toEqual([301]);
  });

  it("sweeps nothing while the recorded daemon is still running", () => {
    const processes = [
      { pid: 100, ppid: 1, startedAt: 1_000_500 },
      { pid: 201, ppid: 100, startedAt: 1_010_000 },
    ];
    expect(selectOrphans(previous, processes, 999, "win32")).toEqual([]);
  });

  it("parses Windows and ps process listings", () => {
    expect(
      parseWindowsProcesses('[{"ProcessId":7,"ParentProcessId":3,"Created":"2026-12-11T12:00:00.0000000Z"}]'),
    ).toEqual([{ pid: 7, ppid: 3, startedAt: Date.parse("2026-12-11T12:00:00Z") }]);
    expect(parseWindowsProcesses('{"ProcessId":8,"ParentProcessId":3,"Created":null}')).toEqual([]);
    expect(parsePosixProcesses("  42     1    42 Fri Dec 11 12:43:00 2026\ngarbage\n")).toEqual([
      { pid: 42, ppid: 1, pgid: 42, startedAt: Date.parse("Fri Dec 11 12:43:00 2026") },
    ]);
  });
});

/** From the OS process list: Bun's `process.kill(pid, 0)` misreports dead pids on Windows. */
const isAlive = async (pid: number) => (await listProcesses()).some((info) => info.pid === pid);

const waitFor = async (check: () => Promise<boolean>, timeoutMs: number) => {
  const deadline = Date.now() + timeoutMs;
  while (!(await check()) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return check();
};

describe("startProcessTracking", () => {
  it("records this daemon and removes the record on a clean stop", async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "argos-orphans-"));
    try {
      const tracking = await startProcessTracking(dataDir, { listProcesses: async () => [] });
      const record = JSON.parse(readFileSync(path.join(dataDir, DAEMON_PROCESS_FILE), "utf8"));
      expect(record.pid).toBe(process.pid);
      tracking.stop();
      expect(existsSync(path.join(dataDir, DAEMON_PROCESS_FILE))).toBe(false);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it(
    "stops the agent process a hard-killed daemon left behind",
    async () => {
      const dataDir = mkdtempSync(path.join(os.tmpdir(), "argos-orphans-"));
      const startedAt = Date.now() - 1000;
      // A stand-in daemon that spawns a long-running "agent" and reports its pid.
      const daemon = spawn(
        process.execPath,
        [
          "-e",
          `const { spawn } = require("node:child_process");
           // Windows: Bun's job object ends non-detached children with their parent,
           // so only an agent outside it (detached) can outlive a crash there.
           const agent = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
             stdio: "ignore",
             detached: process.platform === "win32",
           });
           console.log(agent.pid);
           setInterval(() => {}, 1000);`,
        ],
        // detached: on POSIX the stand-in leads its own process group, as under systemd.
        { stdio: ["ignore", "pipe", "ignore"], detached: true, windowsHide: true },
      );
      let agentPid = 0;
      try {
        agentPid = await new Promise<number>((resolve, reject) => {
          daemon.stdout!.once("data", (data: Buffer) => resolve(Number(data.toString().trim())));
          daemon.once("error", reject);
        });
        expect(await isAlive(agentPid)).toBe(true);
        writeFileSync(
          path.join(dataDir, DAEMON_PROCESS_FILE),
          JSON.stringify({ pid: daemon.pid, startedAt, heartbeatAt: Date.now() }),
        );

        // A crash: on Windows kill() terminates without running any cleanup.
        daemon.kill("SIGKILL");
        expect(await waitFor(async () => !(await isAlive(daemon.pid!)), 5000)).toBe(true);
        expect(await isAlive(agentPid)).toBe(true);

        const logs: Array<string> = [];
        const tracking = await startProcessTracking(dataDir, { log: (message) => logs.push(message) });
        tracking.stop();
        expect(logs).toEqual([]);

        expect(tracking.swept).toContain(agentPid);
        expect(await waitFor(async () => !(await isAlive(agentPid)), 5000)).toBe(true);
      } finally {
        if (agentPid && (await isAlive(agentPid))) {
          process.kill(agentPid, "SIGKILL");
        }
        rmSync(dataDir, { recursive: true, force: true });
      }
    },
    { timeout: 30_000 },
  );
});
