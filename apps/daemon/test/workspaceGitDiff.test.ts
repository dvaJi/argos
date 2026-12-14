import { afterEach, beforeEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DaemonWorkspacePresenter } from "../src/workspace/daemonWorkspacePresenter";

let repo: string;
let presenter: DaemonWorkspacePresenter;

const git = (...args: Array<string>) =>
  execFileSync("git", ["-c", "user.name=Argos Test", "-c", "user.email=test@argos.local", ...args], {
    cwd: repo,
    windowsHide: true,
  });
const write = (file: string, content: string) => {
  fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
  fs.writeFileSync(path.join(repo, file), content);
};

beforeEach(async () => {
  // realpath: git reports the long path, and Windows' temp folder may be a short one.
  repo = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "argos-git-diff-")));
  git("init", "-b", "main");
  git("config", "core.autocrlf", "false");
  write("notes.txt", "one\ntwo\n\n");
  git("add", ".");
  git("commit", "-m", "initial");
  presenter = new DaemonWorkspacePresenter(
    { publish: () => {}, subscribe: () => () => {} },
    "http://127.0.0.1:0",
    path.join(repo, "worktrees"),
  );
  await presenter.registerWorkspace(repo);
});

afterEach(() => {
  fs.rmSync(repo, { recursive: true, force: true });
});

test("large new files are left out of the diff and counted", async () => {
  write("data/big-1.csv", "a,b,c\n".repeat(500_000));
  write("data/big-2.csv", "a,b,c\n".repeat(500_000));
  write("data/small ñ.csv", "x,y\n");
  write("notes.txt", "ONE\ntwo\n\n");

  const diff = await presenter.getGitDiff(repo);

  expect(diff?.omittedFiles).toBe(1);
  expect(diff?.unstaged).toContain("+ONE");
  expect(diff?.unstaged).toContain("+x,y");
  expect(diff?.unstaged.length).toBeLessThan(5 * 1024 * 1024);
});

test("a new folder shows the files inside it", async () => {
  write("docs/a.md", "first\n");
  write("docs/deep/b.md", "second\n");
  write("other.md", "elsewhere\n");
  const entry = (await presenter.getGitStatus(repo))?.changes.find((change) => change.relativePath.startsWith("docs"));

  const diff = await presenter.getGitDiff(repo, entry?.path);

  expect(diff?.unstaged).toContain("+first");
  expect(diff?.unstaged).toContain("+second");
  expect(diff?.unstaged).not.toContain("elsewhere");
  expect(diff?.omittedFiles).toBe(0);
});

test("the patch keeps a blank context line at its end", async () => {
  write("notes.txt", "ONE\ntwo\n\n");

  const diff = await presenter.getGitDiff(repo);

  expect(diff?.unstaged).toEndWith("-one\n+ONE\n two\n \n");
});
