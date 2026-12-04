import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  isValidProjectFolderName,
  parseRepositoryInput,
  projectFolderNameFromTitle,
  repositoryFolderName,
} from "@argos/shared/repositoryInput";
import {
  cloneRepository,
  createProject,
  defaultCommandRunner,
  mapGhRepositories,
  resolveParentDir,
  sameRepository,
  suggestProjectsRoot,
  type CommandResult,
  type CommandRunner,
} from "../src/project/projectImport";

/** Add project: clone / create (docs/features/add-project). */

const ok = (stdout = ""): CommandResult => ({ code: 0, stdout, stderr: "", notFound: false, timedOut: false });
const fail = (stderr: string): CommandResult => ({ code: 128, stdout: "", stderr, notFound: false, timedOut: false });

function recordingRunner(handler: (command: string, args: string[]) => CommandResult | Promise<CommandResult>) {
  const calls: Array<{ command: string; args: string[] }> = [];
  const runner: CommandRunner = async (command, args) => {
    calls.push({ command, args });
    return handler(command, args);
  };
  return { runner, calls };
}

describe("parseRepositoryInput", () => {
  test("owner/repo shorthand is GitHub", () => {
    expect(parseRepositoryInput("dvaJi/argos")).toEqual({
      kind: "github",
      owner: "dvaJi",
      repo: "argos",
      nameWithOwner: "dvaJi/argos",
      cloneUrl: "https://github.com/dvaJi/argos.git",
      folderName: "argos",
    });
  });

  test("GitHub page, clone and ssh URLs", () => {
    for (const input of [
      "https://github.com/dvaJi/argos",
      "https://github.com/dvaJi/argos.git",
      "github.com/dvaJi/argos/tree/master/apps",
      "https://www.github.com/dvaJi/argos?tab=readme",
      "git@github.com:dvaJi/argos.git",
      "ssh://git@github.com/dvaJi/argos.git",
      "  dvaJi/argos.git  ",
    ]) {
      const parsed = parseRepositoryInput(input);
      expect(parsed?.kind).toBe("github");
      expect(parsed && parsed.kind === "github" ? parsed.nameWithOwner : null).toBe("dvaJi/argos");
    }
  });

  test("other hosts are kept as clone URLs", () => {
    expect(parseRepositoryInput("https://gitlab.com/group/sub/my-lib.git")).toEqual({
      kind: "url",
      cloneUrl: "https://gitlab.com/group/sub/my-lib.git",
      folderName: "my-lib",
    });
    expect(parseRepositoryInput("git@bitbucket.org:team/tool.git")?.folderName).toBe("tool");
  });

  test("rejects unsafe or non-repository input", () => {
    for (const input of [
      "",
      "argos",
      "-uhelp",
      "--upload-pack=evil owner/repo",
      "ext::sh -c touch% /tmp/pwned",
      "file:///etc",
      "C:\\Users\\me\\repo",
      "/home/me/repo",
      "owner/",
      "https://github.com/owner",
    ]) {
      expect(parseRepositoryInput(input)).toBeNull();
    }
  });
});

describe("folder names", () => {
  test("repositoryFolderName strips .git and query", () => {
    expect(repositoryFolderName("https://host.dev/a/b/thing.git?x=1")).toBe("thing");
    expect(repositoryFolderName("git@host:thing.git")).toBe("thing");
  });

  test("isValidProjectFolderName", () => {
    expect(isValidProjectFolderName("my-app")).toBe(true);
    expect(isValidProjectFolderName("..")).toBe(false);
    expect(isValidProjectFolderName("a/b")).toBe(false);
    expect(isValidProjectFolderName("a\\b")).toBe(false);
    expect(isValidProjectFolderName("con")).toBe(false);
    expect(isValidProjectFolderName("trailing.")).toBe(false);
  });

  test("projectFolderNameFromTitle", () => {
    expect(projectFolderNameFromTitle("  My Cool App! ")).toBe("my-cool-app");
    expect(projectFolderNameFromTitle("...")).toBe("");
  });
});

describe("mapGhRepositories", () => {
  test("maps both repo list and search repos shapes", () => {
    const list = mapGhRepositories(
      JSON.stringify([{ nameWithOwner: "a/b", description: "", url: "https://github.com/a/b", isPrivate: true }]),
    );
    expect(list).toEqual([
      {
        nameWithOwner: "a/b",
        description: null,
        url: "https://github.com/a/b",
        isPrivate: true,
        isFork: false,
        updatedAt: null,
      },
    ]);
    const search = mapGhRepositories(JSON.stringify([{ fullName: "c/d", visibility: "public", isFork: true }]));
    expect(search[0]).toMatchObject({ nameWithOwner: "c/d", isPrivate: false, isFork: true });
  });
});

describe("sameRepository", () => {
  test("matches GitHub repos across URL forms, case-insensitively", () => {
    const parsed = parseRepositoryInput("dvaJi/Argos")!;
    expect(sameRepository("git@github.com:dvaji/argos.git", parsed)).toBe(true);
    expect(sameRepository("https://github.com/dvaJi/other", parsed)).toBe(false);
  });

  test("keeps path case for other hosts but not host case", () => {
    const parsed = parseRepositoryInput("https://git.example.com/team/App.git")!;
    expect(sameRepository("https://GIT.example.com/team/App", parsed)).toBe(true);
    expect(sameRepository("https://git.example.com/team/app.git", parsed)).toBe(false);
  });
});

describe("clone / create", () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "argos-add-project-"));
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  test("clones GitHub repos with gh when authenticated", async () => {
    const { runner, calls } = recordingRunner((_command, args) => {
      fs.mkdirSync(args[3]!, { recursive: true });
      return ok();
    });
    const result = await cloneRepository(runner, {
      repository: "https://github.com/dvaJi/argos",
      parentDir: root,
      folderName: "argos",
      useGh: true,
    });
    expect(result).toEqual({ path: path.join(root, "argos"), alreadyExisted: false });
    expect(calls[0]).toEqual({
      command: "gh",
      args: ["repo", "clone", "dvaJi/argos", path.join(root, "argos"), "--", "-c", "protocol.ext.allow=never"],
    });
  });

  test("clones with plain git (url after --) without gh", async () => {
    const { runner, calls } = recordingRunner(() => ok());
    await cloneRepository(runner, {
      repository: "https://gitlab.com/g/lib.git",
      parentDir: path.join(root, "nested", "dir"),
      folderName: "lib",
      useGh: true,
    });
    expect(calls[0]!.command).toBe("git");
    expect(calls[0]!.args).toEqual([
      "-c",
      "protocol.ext.allow=never",
      "clone",
      "--",
      "https://gitlab.com/g/lib.git",
      path.join(root, "nested", "dir", "lib"),
    ]);
  });

  test("removes the partial folder and reports git's error on failure", async () => {
    const { runner } = recordingRunner((_command, args) => {
      fs.mkdirSync(args[5]!, { recursive: true });
      fs.writeFileSync(path.join(args[5]!, "partial"), "x");
      return fail("Cloning into 'lib'...\nfatal: repository 'https://x.dev/lib.git/' not found");
    });
    await expect(
      cloneRepository(runner, {
        repository: "https://x.dev/lib.git",
        parentDir: root,
        folderName: "lib",
        useGh: false,
      }),
    ).rejects.toThrow("Clone failed: fatal: repository 'https://x.dev/lib.git/' not found");
    expect(fs.existsSync(path.join(root, "lib"))).toBe(false);
  });

  test("an existing clone of the same repo is added as-is", async () => {
    const target = path.join(root, "argos");
    fs.mkdirSync(target);
    fs.writeFileSync(path.join(target, "README.md"), "hi");
    const { runner, calls } = recordingRunner(() => ok("git@github.com:dvaJi/argos.git\n"));
    const result = await cloneRepository(runner, {
      repository: "dvaJi/argos",
      parentDir: root,
      folderName: "argos",
      useGh: true,
    });
    expect(result).toEqual({ path: target, alreadyExisted: true });
    expect(calls).toHaveLength(1);
    expect(fs.existsSync(path.join(target, "README.md"))).toBe(true);
  });

  test("refuses a non-empty unrelated folder and keeps its contents", async () => {
    const target = path.join(root, "argos");
    fs.mkdirSync(target);
    fs.writeFileSync(path.join(target, "mine.txt"), "keep");
    const { runner } = recordingRunner(() => fail("not a git repository"));
    await expect(
      cloneRepository(runner, { repository: "dvaJi/argos", parentDir: root, folderName: "argos", useGh: true }),
    ).rejects.toThrow("Folder already exists");
    expect(fs.readFileSync(path.join(target, "mine.txt"), "utf8")).toBe("keep");
  });

  test("a second clone into the same folder is refused while the first runs", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const { runner } = recordingRunner(async () => {
      await gate;
      return fail("fatal: boom");
    });
    const input = { repository: "https://x.dev/lib.git", parentDir: root, folderName: "lib", useGh: false };
    const first = cloneRepository(runner, input);
    await expect(cloneRepository(runner, input)).rejects.toThrow("already in progress");
    release();
    await expect(first).rejects.toThrow("Clone failed");
    expect(fs.existsSync(path.join(root, "lib"))).toBe(false);
  });

  test("a failed clone into a pre-existing empty folder leaves the folder", async () => {
    fs.mkdirSync(path.join(root, "lib"));
    const { runner } = recordingRunner(() => fail("fatal: boom"));
    await expect(
      cloneRepository(runner, {
        repository: "https://x.dev/lib.git",
        parentDir: root,
        folderName: "lib",
        useGh: false,
      }),
    ).rejects.toThrow("Clone failed");
    expect(fs.existsSync(path.join(root, "lib"))).toBe(true);
  });

  test("the default runner settles at its deadline", async () => {
    const started = Date.now();
    const result = await defaultCommandRunner(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], {
      timeoutMs: 300,
    });
    expect(result.timedOut).toBe(true);
    expect(result.code).not.toBe(0);
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  test("rejects traversal in folder names and relative parents", async () => {
    const { runner } = recordingRunner(() => ok());
    await expect(
      cloneRepository(runner, { repository: "a/b", parentDir: root, folderName: "../escape", useGh: false }),
    ).rejects.toThrow("Invalid folder name");
    await expect(
      cloneRepository(runner, { repository: "a/b", parentDir: "relative/dir", folderName: "b", useGh: false }),
    ).rejects.toThrow("absolute path");
  });

  test("createProject makes the folder and runs git init", async () => {
    const result = await createProject(defaultCommandRunner, { parentDir: root, folderName: "fresh", initGit: true });
    expect(result.path).toBe(path.join(root, "fresh"));
    expect(fs.existsSync(path.join(root, "fresh", ".git"))).toBe(true);
    await expect(
      createProject(defaultCommandRunner, { parentDir: root, folderName: "fresh", initGit: false }),
    ).rejects.toThrow("Folder already exists");
  });

  test("resolveParentDir expands ~", () => {
    expect(resolveParentDir("~/code", root)).toBe(path.join(root, "code"));
  });

  test("suggestProjectsRoot prefers the parent of a recent project, skipping worktrees", () => {
    const projects = path.join(root, "projects");
    fs.mkdirSync(path.join(projects, "app"), { recursive: true });
    expect(suggestProjectsRoot([path.join(root, ".argos", "worktrees", "x"), path.join(projects, "app")], root)).toBe(
      projects,
    );
    // Case-insensitive filesystems also match the "Projects" candidate.
    expect(suggestProjectsRoot([], root).toLowerCase()).toBe(path.join(root, "projects").toLowerCase());
  });
});
