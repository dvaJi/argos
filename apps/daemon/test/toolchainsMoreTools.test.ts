import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "bun:test";
import { ToolchainService } from "../src/host/toolchains/service";
import { findManagedPython, installPythonWithUv, installToolchain } from "../src/host/toolchains/install";
import { allArchives, archiveFor, pinFor } from "../src/host/toolchains/catalog";
import { systemToolPath } from "../src/host/toolchains/locate";

/**
 * Python (through uv), Bun and Git toolchains: catalog pins, managed layout
 * detection, command rewrites, PATH export for the daemon's own spawns, and
 * the uv-driven Python install. Hermetic: temp dirs and injected probes only.
 */

const EMPTY_ENV = { PATH: "", HOME: "", USERPROFILE: "", ProgramFiles: "", LOCALAPPDATA: "" } as NodeJS.ProcessEnv;
const WIN = process.platform === "win32";
const EXE = (name: string) => (WIN ? `${name}.exe` : name);

const roots: Array<string> = [];
afterEach(() => {
  while (roots.length > 0) {
    fs.rmSync(roots.pop()!, { recursive: true, force: true });
  }
});
const tempRoot = (): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "argos-toolchains-more-"));
  roots.push(dir);
  return dir;
};
const touch = (file: string): string => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "binary");
  return file;
};
const managedRoot = (dataDir: string, tool: "python" | "bun" | "git") =>
  path.join(dataDir, "toolchains", "tools", tool, pinFor(tool));
const pythonExe = (installDir: string) =>
  WIN ? path.join(installDir, "python.exe") : path.join(installDir, "bin", "python3");

describe("toolchain catalog", () => {
  it("pins every archive to https with a full sha256", () => {
    const archives = allArchives();
    expect(archives.map((entry) => entry.tool)).toEqual(expect.arrayContaining(["node", "uv", "bun", "git"]));
    for (const { archive } of archives) {
      expect(archive.url.startsWith("https://")).toBe(true);
      expect(archive.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it("only manages git on Windows (MinGit)", () => {
    expect(archiveFor("git", "win32-x64")?.filename).toContain("MinGit");
    expect(archiveFor("git", "linux-x64")).toBeNull();
    expect(archiveFor("bun", "linux-x64")?.url).toContain(`bun-v${pinFor("bun")}`);
  });
});

describe("python, bun and git toolchains", () => {
  it("resolves managed bun, git (Windows) and uv-managed python trees", async () => {
    const dataDir = tempRoot();
    const bun = touch(path.join(managedRoot(dataDir, "bun"), EXE("bun")));
    const python = touch(pythonExe(path.join(managedRoot(dataDir, "python"), "cpython-3.12.14-test-none")));
    const git = WIN ? touch(path.join(managedRoot(dataDir, "git"), "cmd", "git.exe")) : null;
    const service = new ToolchainService({ dataDir, env: EMPTY_ENV, probeVersion: async () => "x" });

    expect(await service.resolve("bun")).toMatchObject({ source: "managed", path: bun });
    expect(await service.resolve("python")).toMatchObject({ source: "managed", path: python });
    const gitResolved = await service.resolve("git");
    if (WIN) {
      expect(gitResolved).toMatchObject({ source: "managed", path: git });
    } else {
      const systemGit = systemToolPath("git", EMPTY_ENV);
      expect(gitResolved).toMatchObject({ source: systemGit ? "system" : "unconfigured", path: systemGit });
    }
  });

  it("rewrites python, bun, bunx and git commands", async () => {
    const dataDir = tempRoot();
    const bun = touch(path.join(managedRoot(dataDir, "bun"), EXE("bun")));
    const python = touch(pythonExe(path.join(managedRoot(dataDir, "python"), "cpython-3.12.14-test-none")));
    const service = new ToolchainService({ dataDir, env: EMPTY_ENV, probeVersion: async () => "x" });

    expect(await service.resolveCommand("python3", ["-V"])).toEqual({ command: python, args: ["-V"] });
    expect(await service.resolveCommand("python", ["-m", "pip"])).toEqual({ command: python, args: ["-m", "pip"] });
    expect(await service.resolveCommand("bun", ["run", "x.ts"])).toEqual({ command: bun, args: ["run", "x.ts"] });
    // No bunx alias in the tree: `bunx pkg` becomes `bun x pkg`.
    expect(await service.resolveCommand("bunx", ["cowsay"])).toEqual({ command: bun, args: ["x", "cowsay"] });

    const bunx = touch(path.join(managedRoot(dataDir, "bun"), EXE("bunx")));
    expect(service.resolveCommandSync("bunx", ["cowsay"])).toEqual({ command: bunx, args: ["cowsay"] });
    // Unresolved tools pass through untouched.
    expect(await service.resolveCommand("deno", ["run"])).toEqual({ command: "deno", args: ["run"] });
  });

  it.skipIf(!WIN)("never treats the Windows Store python stub as an installed python", () => {
    const stubDir = path.join(tempRoot(), "Microsoft", "WindowsApps");
    touch(path.join(stubDir, EXE("python")));
    touch(path.join(stubDir, EXE("python3")));
    expect(systemToolPath("python", { ...EMPTY_ENV, PATH: stubDir })).toBeNull();

    const realDir = path.join(tempRoot(), "Python312");
    const real = touch(path.join(realDir, EXE("python")));
    expect(systemToolPath("python", { ...EMPTY_ENV, PATH: [stubDir, realDir].join(path.delimiter) })).toBe(real);
  });

  it("exports resolved bin dirs onto the target PATH without reordering existing entries", async () => {
    const dataDir = tempRoot();
    const bun = touch(path.join(managedRoot(dataDir, "bun"), EXE("bun")));
    const systemDir = path.join(tempRoot(), "sysbin");
    touch(path.join(systemDir, EXE("git")));
    const env = { ...EMPTY_ENV, PATH: systemDir };
    const exported: NodeJS.ProcessEnv = { PATH: systemDir };
    const service = new ToolchainService({ dataDir, env, probeVersion: async () => "x", exportPathTo: exported });

    await service.warmup();
    const entries = (exported.PATH ?? "").split(path.delimiter);
    expect(entries.slice(0, -1)).toContain(path.dirname(bun));
    // The system git dir was already on PATH: kept once, in its original place.
    expect(entries.filter((entry) => entry === systemDir)).toEqual([systemDir]);
    expect(entries.at(-1)).toBe(systemDir);
  });

  it("reports which tools Argos can install on this platform", async () => {
    const service = new ToolchainService({ dataDir: tempRoot(), env: EMPTY_ENV, probeVersion: async () => null });
    const byTool = Object.fromEntries((await service.list()).map((status) => [status.tool, status]));
    expect(byTool.python?.installable).toBe(true);
    expect(byTool.python?.pin).toBe(pinFor("python"));
    expect(byTool.ripgrep?.installable).toBe(false);
    expect(byTool.git?.installable).toBe(WIN);
  });
});

describe("python install through uv", () => {
  it("installs into staging, then activates the tree atomically", async () => {
    const dataDir = tempRoot();
    const calls: Array<Array<string>> = [];
    await installPythonWithUv({
      dataDir,
      uvPath: "/fake/uv",
      cancelled: () => false,
      runUv: async (_uv, args) => {
        calls.push(args);
        const installDir = args[args.indexOf("--install-dir") + 1]!;
        touch(pythonExe(path.join(installDir, "cpython-3.12.14-test-none")));
        return { code: 0, stderr: "" };
      },
    });

    expect(calls[0]?.slice(0, 3)).toEqual(["python", "install", pinFor("python")]);
    expect(calls[0]).toContain("--no-bin");
    const root = managedRoot(dataDir, "python");
    expect(findManagedPython(root)).toBe(pythonExe(path.join(root, "cpython-3.12.14-test-none")));
    expect(fs.existsSync(`${root}.incoming`)).toBe(false);
  });

  it("refuses without uv and cleans up a failed install", async () => {
    const dataDir = tempRoot();
    await expect(installPythonWithUv({ dataDir, uvPath: null, cancelled: () => false })).rejects.toThrow(/uv/);

    await expect(
      installPythonWithUv({
        dataDir,
        uvPath: "/fake/uv",
        cancelled: () => false,
        runUv: async () => ({ code: 2, stderr: "network unreachable" }),
      }),
    ).rejects.toThrow(/network unreachable/);
    expect(fs.existsSync(managedRoot(dataDir, "python"))).toBe(false);
  });
});

describe("archive install hooks", () => {
  it("runs postExtract on the staged tree before activation", async () => {
    const dataDir = tempRoot();
    const payload = Buffer.from("bun archive");
    const sha256 = createHash("sha256").update(payload).digest("hex");
    const seen: Array<string> = [];
    await installToolchain("bun", {
      dataDir,
      fetchImpl: (async () => new Response(payload)) as unknown as typeof fetch,
      cancelled: () => false,
      archive: { filename: "bun-test.zip", url: "https://example.invalid/bun.zip", sha256 },
      extract: async (_archive, destination) => {
        touch(path.join(destination, "bun-test", EXE("bun")));
      },
      postExtract: (staged) => {
        seen.push(staged);
        touch(path.join(staged, EXE("bunx")));
      },
    });

    expect(seen[0]?.endsWith(".incoming")).toBe(true);
    expect(fs.existsSync(path.join(managedRoot(dataDir, "bun"), EXE("bunx")))).toBe(true);
  });
});

describe("archive extraction", () => {
  it.skipIf(WIN)("extracts a Bun ZIP and keeps the executable runnable on POSIX", async () => {
    const dataDir = tempRoot();
    const archive = new Bun.Archive({ "bun-install/bun": new TextEncoder().encode("test binary") }, { format: "zip" });
    const payload = Buffer.from(await archive.bytes());
    await installToolchain("bun", {
      dataDir,
      fetchImpl: (async () => new Response(payload)) as unknown as typeof fetch,
      cancelled: () => false,
      archive: {
        filename: "bun-test.zip",
        url: "https://example.invalid/bun.zip",
        sha256: createHash("sha256").update(payload).digest("hex"),
      },
    });
    const binary = path.join(managedRoot(dataDir, "bun"), "bun");
    expect(await Bun.file(binary).text()).toBe("test binary");
    expect(fs.statSync(binary).mode & 0o111).toBe(0o111);
  });

  it("uses the system bsdtar on Windows, never a GNU tar from PATH", async () => {
    const { tarCommand } = await import("../src/host/toolchains/install");
    if (WIN) {
      const root = tempRoot();
      const systemTar = touch(path.join(root, "System32", "tar.exe"));
      expect(tarCommand({ SystemRoot: root })).toBe(systemTar);
      expect(tarCommand({ SystemRoot: path.join(root, "missing") })).toBe("tar");
    } else {
      expect(tarCommand({})).toBe("tar");
    }
  });
});
