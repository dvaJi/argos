import { describe, expect, test } from "bun:test";
import { buildProjects, isWithinProject, joinPath, projectKey, projectLabel, repositoryFolderName } from "./projects";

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
