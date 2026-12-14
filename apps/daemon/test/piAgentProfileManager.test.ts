import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "bun:test";
import { compareSemver, parseNpmSpec, PiAgentProfileManager } from "../src/host/piAgentProfileManager";

const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

function createManager() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "argos-pi-profile-"));
  directories.push(directory);
  return new PiAgentProfileManager(directory, "1.2.3");
}

describe("PiAgentProfileManager", () => {
  it("creates an isolated Pi profile with package resource directories", () => {
    const manager = createManager();
    const profile = manager.ensureProfile("research-agent");

    expect(profile).toContain(path.join("agents", "research-agent", "pi"));
    for (const child of ["extensions", "skills", "prompts", "npm", "git", "sessions"]) {
      expect(fs.statSync(path.join(profile, child)).isDirectory()).toBe(true);
    }
    expect(manager.readSettings("research-agent").packages).toEqual(["@ff-labs/pi-fff"]);
  });

  it("manages packages independently for each agent", () => {
    const manager = createManager();
    manager.installPackage("one", "pi-one");
    manager.installPackage("one", { source: "pi-two", skills: ["skills"] });
    manager.installPackage("two", "pi-other");

    expect(manager.listPackages("one")).toEqual([
      "@ff-labs/pi-fff",
      "pi-one",
      { source: "pi-two", skills: ["skills"] },
    ]);
    expect(manager.listPackages("two")).toEqual(["@ff-labs/pi-fff", "pi-other"]);
    expect(manager.removePackage("one", "pi-one")).toEqual([
      "@ff-labs/pi-fff",
      { source: "pi-two", skills: ["skills"] },
    ]);
  });

  it("applies FFF once and permits a user to remove it", () => {
    const manager = createManager();
    expect(manager.removePackage("one", "@ff-labs/pi-fff")).toEqual([]);
    expect(manager.listPackages("one")).toEqual([]);
  });

  it("requires explicit project trust and stores normalized paths", () => {
    const manager = createManager();
    const project = path.join("some", "project", "..");

    expect(manager.isProjectTrusted("agent", project)).toBe(false);
    expect(manager.setProjectTrusted("agent", project, true)).toBe(true);
    expect(manager.isProjectTrusted("agent", path.resolve(project))).toBe(true);
    expect(manager.setProjectTrusted("agent", project, false)).toBe(false);
  });

  it("rejects agent ids that cannot form a safe profile name", () => {
    const manager = createManager();
    expect(() => manager.ensureProfile("///")).toThrow("valid agent id");
  });

  it("persists managed skills in .argos with a hash registry and Pi location", () => {
    const manager = createManager();
    const first = manager.writeManagedSkill("mail-agent", {
      name: "zoho-mail",
      description: "Use Zoho Mail through its MCP server.",
      instructions: "Use the Zoho MCP tools for inbox and message operations.",
    });

    expect(first).toMatchObject({ name: "zoho-mail", managedVersion: "1.2.3" });
    expect(first.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(
      fs.readFileSync(path.join(manager.getManagedSkillsDir("mail-agent"), "zoho-mail", "SKILL.md"), "utf8"),
    ).toContain("name: zoho-mail");
    expect(manager.readSettings("mail-agent").skills).toContain(manager.getManagedSkillsDir("mail-agent"));
    expect(manager.listManagedSkills("mail-agent")).toEqual([first]);
    expect(manager.validateManagedSkills("mail-agent")).toEqual([{ ...first, exists: true, hashMatches: true }]);
    fs.appendFileSync(path.join(manager.getManagedSkillsDir("mail-agent"), "zoho-mail", "SKILL.md"), "tampered");
    expect(manager.validateManagedSkills("mail-agent")[0]?.hashMatches).toBe(false);

    const updated = manager.writeManagedSkill("mail-agent", {
      name: "zoho-mail",
      description: "Use Zoho Mail safely.",
      instructions: "Never place credentials in messages.",
    });
    expect(updated.installedAt).toBe(first.installedAt);
    expect(updated.sha256).not.toBe(first.sha256);
    expect(manager.removeManagedSkill("mail-agent", "zoho-mail")).toBe(true);
    expect(manager.listManagedSkills("mail-agent")).toEqual([]);
    expect(manager.removeProfile("mail-agent")).toBe(true);
  });

  it("rejects unsafe managed skill names", () => {
    const manager = createManager();
    expect(() =>
      manager.writeManagedSkill("mail-agent", {
        name: "../escape",
        description: "unsafe",
        instructions: "unsafe",
      }),
    ).toThrow("Skill names must be");
  });
});

describe("Pi package updates and changelogs", () => {
  const originalFetch = globalThis.fetch;
  const directories: string[] = [];

  afterEach(() => {
    globalThis.fetch = originalFetch;
    for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
  });

  function createManager() {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "argos-pi-profile-updates-"));
    directories.push(directory);
    return new PiAgentProfileManager(directory, "1.2.3");
  }

  function mockHttp(handler: (url: string) => { status?: number; body?: unknown } | undefined) {
    globalThis.fetch = (async (input: string | URL | Request) => {
      const result = handler(String(input));
      if (!result) {
        return new Response("not found", { status: 404 });
      }
      const body =
        result.body === undefined ? "" : typeof result.body === "string" ? result.body : JSON.stringify(result.body);
      return new Response(body, { status: result.status ?? 200, headers: { "Content-Type": "application/json" } });
    }) as typeof fetch;
  }

  const packument = {
    "dist-tags": { latest: "2.0.0", next: "3.0.0-beta.1" },
    versions: {
      "2.0.0": { repository: { type: "git", url: "git+https://github.com/acme/pi-demo.git" } },
    },
  };

  it("parses npm specs and rejects non-registry sources", () => {
    expect(parseNpmSpec("pi-demo")).toEqual({ name: "pi-demo", spec: "", pinned: false });
    expect(parseNpmSpec("pi-demo@1.2.3")).toEqual({ name: "pi-demo", spec: "1.2.3", pinned: true });
    expect(parseNpmSpec("@acme/pi-demo@^2.0.0")).toEqual({ name: "@acme/pi-demo", spec: "^2.0.0", pinned: true });
    expect(parseNpmSpec("@acme/pi-demo@next")).toEqual({ name: "@acme/pi-demo", spec: "next", pinned: true });
    expect(parseNpmSpec("@acme/pi-demo")).toEqual({ name: "@acme/pi-demo", spec: "", pinned: false });
    expect(parseNpmSpec("github:acme/pi-demo")).toBeNull();
    expect(parseNpmSpec("git+https://github.com/acme/pi-demo.git")).toBeNull();
    expect(parseNpmSpec("https://example.com/pkg.tgz")).toBeNull();
    expect(parseNpmSpec("not a package")).toBeNull();
  });

  it("compares semver versions with prerelease ordering", () => {
    expect(compareSemver("2.0.0", "1.9.9")).toBeGreaterThan(0);
    expect(compareSemver("1.0.0", "1.0.0")).toBe(0);
    expect(compareSemver("3.0.0-beta.1", "2.0.0")).toBeGreaterThan(0);
    expect(compareSemver("1.0.0-rc.1", "1.0.0")).toBeLessThan(0);
    expect(compareSemver("1.0.0", "not-a-version")).toBeGreaterThan(0);
  });

  it("checks installed packages against the npm registry", async () => {
    mockHttp((url) => (url.startsWith("https://registry.npmjs.org/") ? { body: packument } : undefined));
    const manager = createManager();
    manager.installPackage("agent", "@acme/pi-demo@1.0.0");
    manager.installPackage("agent", "@acme/pi-tag@next");
    manager.installPackage("agent", "acme-unpinned");
    manager.installPackage("agent", "git+https://github.com/acme/other.git");

    const updates = await manager.checkPackageUpdates("agent");
    const bySource = new Map(updates.map((item) => [item.source, item]));

    const pinned = bySource.get("@acme/pi-demo@1.0.0");
    expect(pinned).toMatchObject({
      name: "@acme/pi-demo",
      installedSpec: "1.0.0",
      latestVersion: "2.0.0",
      updateAvailable: true,
      pinned: true,
      supported: true,
    });
    expect(bySource.get("@acme/pi-tag@next")).toMatchObject({
      installedSpec: "3.0.0-beta.1",
      latestVersion: "2.0.0",
      updateAvailable: false,
      pinned: true,
    });
    expect(bySource.get("acme-unpinned")).toMatchObject({
      latestVersion: "2.0.0",
      updateAvailable: false,
      pinned: false,
      supported: true,
    });
    expect(bySource.get("git+https://github.com/acme/other.git")).toMatchObject({
      supported: false,
      updateAvailable: false,
    });
  });

  it("updates a package to the latest version and preserves its payload", async () => {
    mockHttp((url) => (url.startsWith("https://registry.npmjs.org/") ? { body: packument } : undefined));
    const manager = createManager();
    manager.installPackage("agent", { source: "@acme/pi-demo@1.0.0", skills: ["demo-skill"] });
    manager.installPackage("agent", "pi-other@0.1.0");

    const packages = await manager.updatePackage("agent", "@acme/pi-demo@1.0.0");

    expect(packages).toEqual([
      "@ff-labs/pi-fff",
      { source: "@acme/pi-demo@2.0.0", skills: ["demo-skill"] },
      "pi-other@0.1.0",
    ]);
    expect(manager.listPackages("agent")).toEqual(packages);
    expect(manager.readSettings("agent").packages).toEqual(packages);
    await expect(manager.updatePackage("agent", "not-installed")).rejects.toThrow("not installed");
  });

  it("assembles changelog markdown from GitHub releases with fallbacks", async () => {
    mockHttp((url) => {
      if (url.startsWith("https://registry.npmjs.org/")) return { body: packument };
      if (url === "https://api.github.com/repos/acme/pi-demo/releases?per_page=10") {
        return {
          body: [
            { tag_name: "v2.0.0", published_at: "2026-02-01T00:00:00Z", body: "Added updates." },
            { tag_name: "v1.0.0", published_at: "2026-01-01T00:00:00Z", body: "Initial release." },
          ],
        };
      }
      return undefined;
    });
    const manager = createManager();
    const result = await manager.fetchPackageChangelog("acme/pi-demo");
    expect(result.name).toBe("acme/pi-demo");
    expect(result.url).toBe("https://github.com/acme/pi-demo/releases");
    expect(result.truncated).toBe(false);
    expect(result.changelog).toContain("## v2.0.0 — 2026-02-01");
    expect(result.changelog).toContain("Added updates.");
    expect(result.changelog).toContain("## v1.0.0 — 2026-01-01");
  });

  it("falls back to the raw CHANGELOG.md when there are no releases", async () => {
    mockHttp((url) => {
      if (url.startsWith("https://registry.npmjs.org/")) return { body: packument };
      if (url === "https://raw.githubusercontent.com/acme/pi-demo/HEAD/CHANGELOG.md") {
        return { body: "# Changelog\n\n## 2.0.0\n\n- Everything." };
      }
      return undefined;
    });
    const manager = createManager();
    const result = await manager.fetchPackageChangelog("acme/pi-demo");
    expect(result.url).toBe("https://github.com/acme/pi-demo/blob/HEAD/CHANGELOG.md");
    expect(result.changelog).toContain("- Everything.");
  });

  it("throws a descriptive error when no changelog source resolves", async () => {
    mockHttp((url) => (url.startsWith("https://registry.npmjs.org/") ? { body: packument } : undefined));
    const manager = createManager();
    await expect(manager.fetchPackageChangelog("acme/pi-demo")).rejects.toThrow("No changelog found for acme/pi-demo");
  });
});
