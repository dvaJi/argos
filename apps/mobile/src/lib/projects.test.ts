import { describe, expect, test } from "bun:test";
import type { ArgosClient } from "./argos";
import {
  browseFolder,
  buildProjects,
  fetchCheckouts,
  isWithinProject,
  joinPath,
  projectKey,
  projectLabel,
  repositoryFolderName,
} from "./projects";

describe("project paths", () => {
  test("keys ignore separators, trailing slashes and Windows case", () => {
    expect(projectKey(String.raw`C:\Users\Me\Code\\`)).toBe("c:/users/me/code");
    expect(projectKey("/home/me//code/")).toBe("/home/me/code");
    expect(projectKey("/home/Me")).toBe("/home/Me");
  });

  test("a subfolder belongs to its project, a sibling with the same prefix does not", () => {
    expect(isWithinProject("/code/app/web", "/code/app")).toBe(true);
    expect(isWithinProject("/code/app", "/code/app/")).toBe(true);
    expect(isWithinProject("/code/app-old", "/code/app")).toBe(false);
  });

  test("clone folder names", () => {
    expect(repositoryFolderName("owner/repo")).toBe("repo");
    expect(repositoryFolderName("https://github.com/owner/repo.git")).toBe("repo");
    expect(repositoryFolderName("git@github.com:owner/repo.git")).toBe("repo");
  });

  test("joins keep the parent's separator style", () => {
    expect(joinPath(String.raw`C:\Users\me\code\\`, "app")).toBe(String.raw`C:\Users\me\code\app`);
    expect(joinPath("/home/me/code", "app")).toBe("/home/me/code/app");
  });
});

describe("project list", () => {
  const settings = (path: string, extra: Record<string, unknown> = {}) => ({
    key: projectKey(path),
    path,
    name: null,
    pinnedAt: null,
    archivedAt: null,
    updatedAt: 1,
    ...extra,
  });

  test("a worktree's chats count for its repository", () => {
    const worktree = "/data/worktrees/a/argos-1";
    const env = (path: string, sessionCount: number) => ({ path, sessionCount, lastUsedAt: 1, isTemp: false });
    const projects = buildProjects(
      [
        { path: worktree, lastAccessedAt: 900 },
        { path: "/code/b", lastAccessedAt: 500 },
        { path: "/code/a", lastAccessedAt: 100 },
      ],
      [settings("/code/a", { name: "Ay" })],
      [env(worktree, 2), env("/code/a", 1)],
      [{ path: worktree, repoRoot: "/code/a", isLinkedWorktree: true }],
    );
    expect(projects.map(({ name, chatCount, lastUsedAt }) => [name, chatCount, lastUsedAt])).toEqual([
      ["Ay", 3, 900],
      ["b", 0, 500],
    ]);
    expect(projectLabel(worktree, projects)).toBe("Ay");
  });

  test("asks about each folder with chats once", async () => {
    const asked: Array<Array<string>> = [];
    const client = {
      route: async (_name: string, input: any) => {
        asked.push(input.paths);
        return {
          checkouts: input.paths.map((path: string) => ({ path, repoRoot: "/a", isLinkedWorktree: true })),
        } as never;
      },
    };
    expect(await fetchCheckouts(client, ["/w1", "/empty"], new Set(["/w1"]))).toHaveLength(1);
    expect(await fetchCheckouts(client, ["/w1", "/w2"], new Set(["/w1", "/w2"]))).toHaveLength(2);
    expect(asked).toEqual([["/w1"], ["/w2"]]);
  });

  test("joins recent folders, settings and chat counts", () => {
    const projects = buildProjects(
      [
        { path: "/code/a", lastAccessedAt: 300 },
        { path: "/code/b", lastAccessedAt: 200 },
        { path: "/tmp/argos-scratch", lastAccessedAt: 900 },
      ],
      [
        settings("/code/b/", { name: "Bee", pinnedAt: 5 }),
        settings("/code/c", { archivedAt: 9, updatedAt: 999 }),
        // A settings row the daemon left out of `recent`: its folder is gone.
        settings("/code/d", { updatedAt: 100 }),
      ],
      [
        { path: "/code/a", sessionCount: 4, lastUsedAt: 300, isTemp: false },
        { path: "/tmp/argos-scratch", sessionCount: 1, lastUsedAt: 900, isTemp: true },
      ],
    );
    expect(projects.map((project) => [project.name, project.pinned, project.archived, project.chatCount])).toEqual([
      ["Bee", true, false, 0],
      ["a", false, false, 4],
      ["c", false, true, 0],
    ]);
    expect(projectLabel("/code/b", projects)).toBe("Bee");
    expect(projectLabel("/elsewhere/x", projects)).toBe("x");
    expect(projectLabel(null, projects)).toBe("");
  });
});

describe("folder browsing", () => {
  test("asks for the typed path and keeps only folders", async () => {
    const calls: Array<{ name: string; input: unknown }> = [];
    const client = {
      route: (name: string, input: unknown) => {
        calls.push({ name, input });
        return Promise.resolve({
          path: "/home/me/code",
          parent: "/home/me",
          home: "/home/me",
          separator: "/",
          entries: [
            { name: "argos", path: "/home/me/code/argos", isDirectory: true },
            { name: "notes.txt", path: "/home/me/code/notes.txt", isDirectory: false },
          ],
        });
      },
    } as unknown as ArgosClient;

    const listing = await browseFolder(client, "  ~/code ");
    expect(calls).toEqual([{ name: "workspace.browseDirectory", input: { path: "~/code" } }]);
    expect(listing).toEqual({
      path: "/home/me/code",
      parent: "/home/me",
      home: "/home/me",
      folders: [{ name: "argos", path: "/home/me/code/argos" }],
    });

    await browseFolder(client, "   ");
    expect(calls[1]).toEqual({ name: "workspace.browseDirectory", input: {} });
  });
});
