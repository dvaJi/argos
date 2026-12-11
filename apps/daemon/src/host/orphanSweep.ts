/**
 * Cleans up agent processes (Pi workers, ACP agents, MCP stdio servers) that a
 * crashed daemon left running (docs/issues/restart-recovery).
 *
 * The daemon records its pid and start time in `daemon-process.json`, refreshes
 * a heartbeat while it runs, and deletes the record on a clean shutdown. A
 * record found at boot means the previous daemon died without cleaning up. Its
 * leftovers are found by ancestry, never by name:
 *   - Windows keeps a dead parent's pid as `ParentProcessId`, so children of
 *     the old pid are matched;
 *   - POSIX re-parents orphans, but they keep the process group, which is the
 *     daemon's pid when it led one (systemd, a shell job).
 * Pids get reused, so a candidate must also have started while the old daemon
 * was alive (between its start and its last heartbeat). Nothing is swept if
 * the old daemon is somehow still running.
 *
 * On Windows, Bun already ends a dead parent's non-detached children (they share
 * its job object), so there the sweep only catches processes that escaped it.
 * On Linux and macOS orphans survive, which is where the sweep matters.
 */
import { execFile } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const DAEMON_PROCESS_FILE = "daemon-process.json";
export const HEARTBEAT_INTERVAL_MS = 30_000;
/** Slack for clock granularity (ps reports whole seconds) and a heartbeat in flight. */
const START_TOLERANCE_MS = 2000;

export interface DaemonProcessRecord {
  pid: number;
  startedAt: number;
  heartbeatAt: number;
}

export interface ProcessInfo {
  pid: number;
  ppid: number;
  /** Process group; POSIX only. */
  pgid?: number;
  startedAt: number;
}

/** Leftovers of a dead daemon: descendants by ancestry that started during its lifetime. */
export function selectOrphans(
  previous: DaemonProcessRecord,
  processes: Array<ProcessInfo>,
  selfPid: number,
  platform: NodeJS.Platform = process.platform,
): Array<number> {
  const oldDaemon = processes.find((info) => info.pid === previous.pid);
  if (oldDaemon && Math.abs(oldDaemon.startedAt - previous.startedAt) <= START_TOLERANCE_MS) {
    // The recorded daemon is still running (two daemons, one data dir): its children are not orphans.
    return [];
  }
  const from = previous.startedAt - START_TOLERANCE_MS;
  const until = previous.heartbeatAt + HEARTBEAT_INTERVAL_MS + START_TOLERANCE_MS;
  const orphans: Array<number> = [];
  for (const info of processes) {
    const descendant = platform === "win32" ? info.ppid === previous.pid : info.pgid === previous.pid;
    const startedWhileAlive = info.startedAt >= from && info.startedAt <= until;
    if (info.pid !== selfPid && info.pid !== previous.pid && descendant && startedWhileAlive) {
      orphans.push(info.pid);
    }
  }
  return orphans;
}

/** Parses `Get-CimInstance Win32_Process | ConvertTo-Json` output (CreationDate as an ISO string). */
export function parseWindowsProcesses(json: string): Array<ProcessInfo> {
  const parsed = JSON.parse(json || "[]") as unknown;
  const rows = (Array.isArray(parsed) ? parsed : [parsed]) as Array<{
    ProcessId?: number;
    ParentProcessId?: number;
    Created?: string;
  }>;
  return rows
    .map((row) => ({
      pid: Number(row.ProcessId),
      ppid: Number(row.ParentProcessId),
      startedAt: row.Created ? Date.parse(row.Created) : Number.NaN,
    }))
    .filter((info) => Number.isFinite(info.pid) && Number.isFinite(info.startedAt));
}

/** Parses `ps -A -o pid=,ppid=,pgid=,lstart=` output (lstart is local time, e.g. `Fri Dec 11 12:43:00 2026`). */
export function parsePosixProcesses(output: string): Array<ProcessInfo> {
  const processes: Array<ProcessInfo> = [];
  for (const line of output.split("\n")) {
    const match = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(.+)$/);
    if (!match) {
      continue;
    }
    const startedAt = Date.parse(match[4]);
    if (Number.isFinite(startedAt)) {
      processes.push({ pid: Number(match[1]), ppid: Number(match[2]), pgid: Number(match[3]), startedAt });
    }
  }
  return processes;
}

export async function listProcesses(): Promise<Array<ProcessInfo>> {
  if (process.platform === "win32") {
    const script =
      "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId," +
      "@{n='Created';e={$_.CreationDate.ToUniversalTime().ToString('o')}} | ConvertTo-Json -Compress";
    const { stdout } = await execFileAsync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
      windowsHide: true,
      maxBuffer: 32 * 1024 * 1024,
    });
    return parseWindowsProcesses(stdout);
  }
  const { stdout } = await execFileAsync("ps", ["-A", "-o", "pid=,ppid=,pgid=,lstart="], {
    maxBuffer: 32 * 1024 * 1024,
  });
  return parsePosixProcesses(stdout);
}

async function killTree(pid: number): Promise<void> {
  if (process.platform === "win32") {
    await execFileAsync("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true });
    return;
  }
  process.kill(pid, "SIGTERM");
}

export interface OrphanSweepDeps {
  listProcesses?: () => Promise<Array<ProcessInfo>>;
  killTree?: (pid: number) => Promise<void>;
  now?: () => number;
  log?: (message: string) => void;
}

/**
 * Boot: sweeps a crashed predecessor's leftovers, then records this daemon.
 * Returns the heartbeat stopper and the record remover for a clean shutdown.
 */
export async function startProcessTracking(
  dataDir: string,
  deps: OrphanSweepDeps = {},
): Promise<{ swept: Array<number>; stop: () => void }> {
  const file = join(dataDir, DAEMON_PROCESS_FILE);
  const now = deps.now ?? Date.now;
  const log = deps.log ?? (() => undefined);
  let swept: Array<number> = [];

  const previous = await readRecord(file);
  if (previous && previous.pid !== process.pid) {
    try {
      const orphans = selectOrphans(previous, await (deps.listProcesses ?? listProcesses)(), process.pid);
      for (const pid of orphans) {
        try {
          await (deps.killTree ?? killTree)(pid);
          swept.push(pid);
        } catch (error) {
          log(`[orphans] Could not stop leftover process ${pid}: ${String(error)}`);
        }
      }
    } catch (error) {
      log(`[orphans] Could not list processes to sweep: ${String(error)}`);
      swept = [];
    }
  }

  const startedAt = now() - Math.round(process.uptime() * 1000);
  let stopped = false;
  const write = async () => {
    try {
      await Bun.write(file, JSON.stringify({ pid: process.pid, startedAt, heartbeatAt: now() }));
    } catch (error) {
      log(`[orphans] Could not record the daemon process: ${String(error)}`);
    }
  };
  await write();
  const heartbeat = setInterval(() => {
    // A heartbeat racing a clean stop must not recreate the removed record.
    if (!stopped) {
      void write();
    }
  }, HEARTBEAT_INTERVAL_MS);
  heartbeat.unref?.();

  return {
    swept,
    stop: () => {
      stopped = true;
      clearInterval(heartbeat);
      rmSync(file, { force: true });
    },
  };
}

async function readRecord(path: string): Promise<DaemonProcessRecord | null> {
  const file = Bun.file(path);
  if (!(await file.exists())) {
    return null;
  }
  try {
    const record = JSON.parse(await file.text()) as Partial<DaemonProcessRecord>;
    if (
      typeof record.pid === "number" &&
      typeof record.startedAt === "number" &&
      typeof record.heartbeatAt === "number"
    ) {
      return { pid: record.pid, startedAt: record.startedAt, heartbeatAt: record.heartbeatAt };
    }
  } catch {
    // A torn write from a crash: nothing to trust, so nothing to sweep.
  }
  return null;
}
