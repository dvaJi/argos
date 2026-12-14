// bun-file-io-exception: sync profile-manager API (validateManagedSkills, writeManagedSkill,
// …) with a deeply sync-chained internal call graph (ensureProfile → writeSettings → …).
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

export type PiPackageEntry =
  | string
  | {
      source: string;
      extensions?: Array<string>;
      skills?: Array<string>;
      prompts?: Array<string>;
      themes?: Array<string>;
    };

export interface PiAgentSettings {
  packages?: Array<PiPackageEntry>;
  extensions?: Array<string>;
  skills?: Array<string>;
  prompts?: Array<string>;
  defaultProvider?: string;
  defaultModel?: string;
  defaultThinkingLevel?: string;
  defaultProjectTrust?: "ask" | "always" | "never";
  enableAnalytics?: boolean;
  compaction?: {
    enabled?: boolean;
    reserveTokens?: number;
    keepRecentTokens?: number;
  };
  retry?: {
    enabled?: boolean;
    maxRetries?: number;
    baseDelayMs?: number;
  };
  trustedProjects?: Array<string>;
  appliedArgosDefaults?: Array<string>;
  [key: string]: unknown;
}

const FFF_PACKAGE = "@ff-labs/pi-fff";
const FFF_DEFAULT_ID = "pi-fff-v1";

export interface ManagedAgentSkillRecord {
  name: string;
  sha256: string;
  managedVersion: string;
  installedAt: number;
  updatedAt: number;
}

const normalizeAgentId = (agentId: string): string => {
  const normalized = agentId
    .trim()
    .replaceAll(/[^a-zA-Z0-9._-]+/g, "-")
    .replaceAll(/^-+|-+$/g, "");
  if (!normalized) {
    throw new Error("A valid agent id is required for the Pi profile.");
  }
  return normalized;
};

const packageSource = (entry: PiPackageEntry): string => (typeof entry === "string" ? entry : entry.source);

const NPM_PACKAGE_NAME_RE = /^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/i;
const CHANGELOG_MAX_CHARS = 48_000;

/** Parsed npm source: `name`, `name@version`, `name@dist-tag`, or a semver range. */
export interface NpmPackageSpec {
  name: string;
  /** Raw spec after `@` ("" when unpinned / `latest`). */
  spec: string;
  /** False for unpinned sources and the `latest` dist-tag (they float). */
  pinned: boolean;
}

export function parseNpmSpec(source: string): NpmPackageSpec | null {
  const trimmed = source.trim();
  if (!trimmed || /^[a-z][a-z0-9+.-]*:/i.test(trimmed) || trimmed.includes("://") || /\s/.test(trimmed)) {
    // git+, github:, https:, file:… sources are not npm registry packages.
    return null;
  }
  let name = trimmed;
  let spec = "";
  if (trimmed.startsWith("@")) {
    const index = trimmed.indexOf("@", 1);
    if (index > 0) {
      name = trimmed.slice(0, index);
      spec = trimmed.slice(index + 1);
    }
  } else {
    const index = trimmed.indexOf("@");
    if (index > 0) {
      name = trimmed.slice(0, index);
      spec = trimmed.slice(index + 1);
    }
  }
  if (!NPM_PACKAGE_NAME_RE.test(name)) {
    return null;
  }
  const isLatestTag = /^latest$/i.test(spec);
  return { name, spec: isLatestTag ? "" : spec, pinned: spec.length > 0 && !isLatestTag };
}

/** Semver-style comparison; prerelease sorts before release, unparseable input compares lexically. */
export function compareSemver(a: string, b: string): number {
  const parse = (value: string) => {
    const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/i.exec(value.trim());
    return match
      ? { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]), pre: match[4] ?? null }
      : null;
  };
  const left = parse(a);
  const right = parse(b);
  if (!left && !right) {
    return a.localeCompare(b);
  }
  if (!left) {
    return -1;
  }
  if (!right) {
    return 1;
  }
  for (const key of ["major", "minor", "patch"] as const) {
    if (left[key] !== right[key]) {
      return left[key] - right[key];
    }
  }
  if (left.pre && right.pre) {
    return left.pre.localeCompare(right.pre);
  }
  if (left.pre) {
    return -1;
  }
  if (right.pre) {
    return 1;
  }
  return 0;
}

/** First plain semver inside a range spec ("^1.2.3" → "1.2.3"), else "". */
const leadingSemver = (spec: string): string => /(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/.exec(spec)?.[1] ?? "";

const extractGitHubRepoUrl = (value: unknown): string | null => {
  const raw = typeof value === "string" ? value : typeof (value as any)?.url === "string" ? (value as any).url : "";
  const match = /github\.com[/:]([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)/i.exec(raw);
  if (!match) {
    return null;
  }
  return `https://github.com/${match[1]}/${match[2].replace(/\.git$/i, "")}`;
};

const truncateChangelog = (text: string): { changelog: string; truncated: boolean } =>
  text.length > CHANGELOG_MAX_CHARS
    ? { changelog: `${text.slice(0, CHANGELOG_MAX_CHARS)}\n\n… truncated`, truncated: true }
    : { changelog: text, truncated: false };

/**
 * Owns the filesystem profile used by Pi for one Argos agent. Keeping this
 * concern outside the chat runtime makes package/settings management usable
 * even when the agent has no active session.
 */
export class PiAgentProfileManager {
  constructor(
    private readonly dataDir: string,
    private readonly appVersion = "dev",
  ) {}

  getProfileDir(agentId: string): string {
    return path.join(this.dataDir, "agents", normalizeAgentId(agentId), "pi");
  }

  getSettingsPath(agentId: string): string {
    return path.join(this.getProfileDir(agentId), "settings.json");
  }

  getSessionDir(agentId: string): string {
    return path.join(this.getProfileDir(agentId), "sessions");
  }

  getManagedSkillsDir(agentId: string): string {
    return path.join(this.getProfileDir(agentId), ".argos", "skills");
  }

  getManagedSkillsRegistryPath(agentId: string): string {
    return path.join(this.getProfileDir(agentId), ".argos", "skills-registry.json");
  }

  ensureProfile(agentId: string): string {
    const profileDir = this.getProfileDir(agentId);
    for (const child of ["extensions", "skills", "prompts", "npm", "git", "sessions"]) {
      fs.mkdirSync(path.join(profileDir, child), { recursive: true });
    }
    fs.mkdirSync(this.getManagedSkillsDir(agentId), { recursive: true });

    const settingsPath = this.getSettingsPath(agentId);
    if (!fs.existsSync(settingsPath)) {
      this.writeSettings(agentId, {
        packages: [],
        defaultProjectTrust: "ask",
        enableAnalytics: false,
        compaction: { enabled: true },
        retry: { enabled: true, maxRetries: 3, baseDelayMs: 2000 },
      });
    }
    this.applyArgosDefaults(agentId);
    this.registerManagedSkillsLocation(agentId);
    return profileDir;
  }

  listManagedSkills(agentId: string): Array<ManagedAgentSkillRecord> {
    this.ensureProfile(agentId);
    return this.readManagedSkillsRegistry(agentId);
  }

  validateManagedSkills(agentId: string): Array<ManagedAgentSkillRecord & { exists: boolean; hashMatches: boolean }> {
    this.ensureProfile(agentId);
    return this.readManagedSkillsRegistry(agentId).map((record) => {
      const skillPath = path.join(this.getManagedSkillsDir(agentId), record.name, "SKILL.md");
      const exists = fs.existsSync(skillPath) && fs.statSync(skillPath).isFile();
      const sha256 = exists ? createHash("sha256").update(fs.readFileSync(skillPath)).digest("hex") : "";
      return { ...record, exists, hashMatches: exists && sha256 === record.sha256 };
    });
  }

  writeManagedSkill(
    agentId: string,
    input: { name: string; description: string; instructions: string },
  ): ManagedAgentSkillRecord {
    this.ensureProfile(agentId);
    const name = this.normalizeSkillName(input.name);
    const description = input.description.trim();
    const instructions = input.instructions.trim();
    if (!description) {
      throw new Error("A managed skill description is required.");
    }
    if (!instructions) {
      throw new Error("Managed skill instructions are required.");
    }

    const content = `---\nname: ${name}\ndescription: ${JSON.stringify(description.replaceAll(/\r?\n/g, " "))}\n---\n\n${instructions}\n`;
    const sha256 = createHash("sha256").update(content).digest("hex");
    const skillDir = path.join(this.getManagedSkillsDir(agentId), name);
    fs.mkdirSync(skillDir, { recursive: true });
    const skillPath = path.join(skillDir, "SKILL.md");
    const temporaryPath = `${skillPath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(temporaryPath, content, "utf8");
    this.atomicRename(temporaryPath, skillPath);

    const now = Date.now();
    const registry = this.readManagedSkillsRegistry(agentId);
    const existing = registry.find((entry) => entry.name === name);
    const record: ManagedAgentSkillRecord = {
      name,
      sha256,
      managedVersion: this.appVersion,
      installedAt: existing?.installedAt ?? now,
      updatedAt: now,
    };
    this.writeManagedSkillsRegistry(agentId, [...registry.filter((entry) => entry.name !== name), record]);
    return record;
  }

  removeManagedSkill(agentId: string, requestedName: string): boolean {
    this.ensureProfile(agentId);
    const name = this.normalizeSkillName(requestedName);
    const skillsRoot = path.resolve(this.getManagedSkillsDir(agentId));
    const skillDir = path.resolve(skillsRoot, name);
    if (path.dirname(skillDir) !== skillsRoot) {
      throw new Error("Managed skill path escaped its root.");
    }
    const existed = fs.existsSync(skillDir);
    if (existed) {
      fs.rmSync(skillDir, { recursive: true, force: true });
    }
    const registry = this.readManagedSkillsRegistry(agentId).filter((entry) => entry.name !== name);
    this.writeManagedSkillsRegistry(agentId, registry);
    return existed;
  }

  removeProfile(agentId: string): boolean {
    const profileRoot = path.resolve(path.join(this.dataDir, "agents"));
    const profileDir = path.resolve(this.getProfileDir(agentId));
    if (path.dirname(path.dirname(profileDir)) !== profileRoot) {
      throw new Error("Agent profile path escaped its root.");
    }
    const existed = fs.existsSync(profileDir);
    if (existed) {
      fs.rmSync(profileDir, { recursive: true, force: true });
    }
    return existed;
  }

  readSettings(agentId: string): PiAgentSettings {
    this.ensureProfileDirectories(agentId);
    const settingsPath = this.getSettingsPath(agentId);
    if (!fs.existsSync(settingsPath)) {
      return {};
    }
    try {
      const value = JSON.parse(fs.readFileSync(settingsPath, "utf8")) as unknown;
      return value && typeof value === "object" && !Array.isArray(value) ? (value as PiAgentSettings) : {};
    } catch (error) {
      throw new Error(`Unable to read Pi settings for agent ${agentId}: ${String(error)}`);
    }
  }

  writeSettings(agentId: string, settings: PiAgentSettings): void {
    this.ensureProfileDirectories(agentId);
    const settingsPath = this.getSettingsPath(agentId);
    const temporaryPath = `${settingsPath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(temporaryPath, `${JSON.stringify(settings, null, 2)}\n`, "utf8");
    fs.renameSync(temporaryPath, settingsPath);
  }

  listPackages(agentId: string): Array<PiPackageEntry> {
    this.ensureProfile(agentId);
    const packages = this.readSettings(agentId).packages;
    return Array.isArray(packages) ? packages : [];
  }

  installPackage(agentId: string, entry: PiPackageEntry): Array<PiPackageEntry> {
    this.ensureProfile(agentId);
    const source = packageSource(entry).trim();
    if (!source) {
      throw new Error("A Pi package source is required.");
    }
    const settings = this.readSettings(agentId);
    const current = Array.isArray(settings.packages) ? settings.packages : [];
    const next = [...current.filter((item) => packageSource(item) !== source), entry];
    this.writeSettings(agentId, { ...settings, packages: next });
    return next;
  }

  removePackage(agentId: string, source: string): Array<PiPackageEntry> {
    this.ensureProfile(agentId);
    const settings = this.readSettings(agentId);
    const current = Array.isArray(settings.packages) ? settings.packages : [];
    const next = current.filter((item) => packageSource(item) !== source);
    this.writeSettings(agentId, { ...settings, packages: next });
    return next;
  }

  isProjectTrusted(agentId: string, projectDir: string): boolean {
    const target = path.resolve(projectDir);
    const trusted = this.readSettings(agentId).trustedProjects;
    return Array.isArray(trusted) && trusted.includes(target);
  }

  setProjectTrusted(agentId: string, projectDir: string, value: boolean): boolean {
    const target = path.resolve(projectDir);
    const settings = this.readSettings(agentId);
    const current = Array.isArray(settings.trustedProjects) ? settings.trustedProjects : [];
    const trustedProjects = value
      ? Array.from(new Set([...current, target]))
      : current.filter((item) => item !== target);
    this.writeSettings(agentId, { ...settings, trustedProjects });
    return trustedProjects.includes(target);
  }

  async searchPackages(query: string): Promise<
    Array<{
      name: string;
      version: string;
      description: string;
      publisher?: string;
      updatedAt?: string;
      npmUrl: string;
    }>
  > {
    const terms = ["keywords:pi-package", query.trim()].filter(Boolean).join(" ");
    const url = new URL("https://registry.npmjs.org/-/v1/search");
    url.searchParams.set("text", terms);
    url.searchParams.set("size", "30");
    const response = await fetch(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
    if (!response.ok) {
      throw new Error(`npm package search failed (${response.status})`);
    }
    const body = (await response.json()) as { objects?: Array<{ package?: Record<string, any> }> };
    return (body.objects ?? [])
      .map((item) => item.package ?? {})
      .filter((item) => typeof item.name === "string")
      .map((item) => ({
        name: String(item.name),
        version: String(item.version ?? ""),
        description: String(item.description ?? ""),
        publisher: typeof item.publisher?.username === "string" ? item.publisher.username : undefined,
        updatedAt: typeof item.date === "string" ? item.date : undefined,
        npmUrl: `https://www.npmjs.com/package/${encodeURIComponent(String(item.name))}`,
      }));
  }

  /**
   * Resolves every installed package against the npm registry. Non-registry
   * sources (git URLs, local paths) are reported as unsupported instead of
   * failing the whole check.
   */
  async checkPackageUpdates(agentId: string): Promise<
    Array<{
      source: string;
      name: string;
      installedSpec: string;
      latestVersion: string;
      updateAvailable: boolean;
      pinned: boolean;
      supported: boolean;
      registryUrl: string;
    }>
  > {
    const packages = this.listPackages(agentId);
    return Promise.all(
      packages.map(async (entry) => {
        const source = packageSource(entry);
        const npmUrl = `https://www.npmjs.com/package/${encodeURIComponent(source)}`;
        const spec = parseNpmSpec(source);
        if (!spec) {
          return {
            source,
            name: source,
            installedSpec: "",
            latestVersion: "",
            updateAvailable: false,
            pinned: false,
            supported: false,
            registryUrl: npmUrl,
          };
        }
        let latestVersion = "";
        let packument: any;
        try {
          packument = await this.fetchPackument(spec.name);
          latestVersion = String(packument?.["dist-tags"]?.latest ?? "");
        } catch {
          // Network/registry failures leave latestVersion empty; the entry is
          // still reported so the panel can render a "could not check" state.
        }
        let installedVersion = "";
        if (spec.pinned) {
          installedVersion = leadingSemver(spec.spec);
          if (!installedVersion && packument) {
            // Dist-tag specs (e.g. `name@next`) resolve through dist-tags.
            const tagVersion = packument?.["dist-tags"]?.[spec.spec];
            if (typeof tagVersion === "string") {
              installedVersion = tagVersion;
            }
          }
        }
        const updateAvailable = Boolean(
          latestVersion && installedVersion && compareSemver(latestVersion, installedVersion) > 0,
        );
        return {
          source,
          name: spec.name,
          installedSpec: installedVersion || spec.spec,
          latestVersion,
          updateAvailable,
          pinned: spec.pinned,
          supported: true,
          registryUrl: npmUrl,
        };
      }),
    );
  }

  /**
   * Rewrites one installed entry to `name@<latest>`, preserving object-form
   * payloads (extensions/skills/prompts/themes) and the entry's position.
   * Explicitly updating an unpinned source pins it to the resolved latest.
   */
  async updatePackage(agentId: string, source: string): Promise<Array<PiPackageEntry>> {
    const current = this.listPackages(agentId);
    const entry = current.find((item) => packageSource(item) === source);
    if (!entry) {
      throw new Error(`Pi package is not installed: ${source}`);
    }
    const spec = parseNpmSpec(source);
    if (!spec) {
      throw new Error(`Only npm registry packages can be updated: ${source}`);
    }
    const packument = await this.fetchPackument(spec.name);
    const latestVersion = String(packument?.["dist-tags"]?.latest ?? "");
    if (!latestVersion) {
      throw new Error(`npm registry has no latest dist-tag for ${spec.name}`);
    }
    const nextSource = `${spec.name}@${latestVersion}`;
    const replaced: PiPackageEntry = typeof entry === "string" ? nextSource : { ...entry, source: nextSource };
    const settings = this.readSettings(agentId);
    const packages = current.map((item) => (packageSource(item) === source ? replaced : item));
    this.writeSettings(agentId, { ...settings, packages });
    return packages;
  }

  /**
   * Best-effort changelog lookup: GitHub release notes when the package has a
   * GitHub repository, then the repo's CHANGELOG.md at HEAD, then the versioned
   * file on unpkg. Throws with a pointer to npm when nothing resolves.
   */
  async fetchPackageChangelog(
    name: string,
  ): Promise<{ name: string; changelog: string; url: string; truncated: boolean }> {
    const packageName = name.trim();
    if (!packageName) {
      throw new Error("A package name is required.");
    }
    const packument = await this.fetchPackument(packageName);
    const latestVersion = String(packument?.["dist-tags"]?.latest ?? "");
    const latestManifest = latestVersion ? packument?.versions?.[latestVersion] : undefined;
    const repoUrl =
      extractGitHubRepoUrl(latestManifest?.repository) ??
      extractGitHubRepoUrl(packument?.repository) ??
      extractGitHubRepoUrl(latestManifest?.bugs?.url) ??
      extractGitHubRepoUrl(latestManifest?.homepage);
    const npmUrl = `https://www.npmjs.com/package/${encodeURIComponent(packageName)}`;
    const attempts: Array<{ url: string; load: () => Promise<string> }> = [];
    if (repoUrl) {
      attempts.push(
        {
          url: `${repoUrl}/releases`,
          load: () => this.fetchGitHubReleasesChangelog(repoUrl),
        },
        {
          url: `${repoUrl}/blob/HEAD/CHANGELOG.md`,
          load: () =>
            this.fetchText(
              `${repoUrl.replace("https://github.com/", "https://raw.githubusercontent.com/")}/HEAD/CHANGELOG.md`,
            ),
        },
      );
    }
    attempts.push({
      url: npmUrl,
      load: () => this.fetchText(`https://unpkg.com/${packageName}@${latestVersion || "latest"}/CHANGELOG.md`),
    });
    for (const attempt of attempts) {
      try {
        const text = await attempt.load();
        if (!text.trim()) {
          continue;
        }
        const { changelog, truncated } = truncateChangelog(text);
        return { name: packageName, changelog, url: attempt.url, truncated };
      } catch {
        // Try the next source; npm remains the final fallback link in the error.
      }
    }
    throw new Error(`No changelog found for ${packageName}. See ${npmUrl}.`);
  }

  private async fetchPackument(name: string): Promise<any> {
    const response = await fetch(`https://registry.npmjs.org/${encodeURIComponent(name)}`, {
      headers: { Accept: "application/vnd.npm.install-v1+json, application/json" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      throw new Error(`npm registry lookup failed for ${name} (${response.status})`);
    }
    return response.json();
  }

  private async fetchText(url: string): Promise<string> {
    const response = await fetch(url, {
      headers: { Accept: "text/plain, application/json" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      throw new Error(`Request failed for ${url} (${response.status})`);
    }
    return response.text();
  }

  private async fetchGitHubReleasesChangelog(repoUrl: string): Promise<string> {
    const apiRepoUrl = repoUrl.replace("https://github.com/", "https://api.github.com/repos/");
    const response = await fetch(`${apiRepoUrl}/releases?per_page=10`, {
      headers: { Accept: "application/vnd.github+json" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      throw new Error(`GitHub releases request failed (${response.status})`);
    }
    const releases = (await response.json()) as Array<Record<string, any>>;
    const sections = (Array.isArray(releases) ? releases : [])
      .filter((release) => typeof release?.tag_name === "string")
      .map((release) => {
        const date = typeof release.published_at === "string" ? release.published_at.slice(0, 10) : "";
        const heading = date ? `${release.tag_name} — ${date}` : String(release.tag_name);
        const body = typeof release.body === "string" ? release.body.trim() : "";
        return `## ${heading}\n\n${body || "No release notes."}`;
      });
    if (!sections.length) {
      throw new Error("No published GitHub releases.");
    }
    return sections.join("\n\n");
  }

  private ensureProfileDirectories(agentId: string): void {
    fs.mkdirSync(this.getProfileDir(agentId), { recursive: true });
  }

  private applyArgosDefaults(agentId: string): void {
    const settings = this.readSettings(agentId);
    const applied = Array.isArray(settings.appliedArgosDefaults) ? settings.appliedArgosDefaults : [];
    if (applied.includes(FFF_DEFAULT_ID)) {
      return;
    }
    const packages = Array.isArray(settings.packages) ? settings.packages : [];
    const nextPackages = packages.some((entry) => packageSource(entry) === FFF_PACKAGE)
      ? packages
      : [...packages, FFF_PACKAGE];
    this.writeSettings(agentId, {
      ...settings,
      packages: nextPackages,
      appliedArgosDefaults: [...applied, FFF_DEFAULT_ID],
    });
  }

  private registerManagedSkillsLocation(agentId: string): void {
    const managedSkillsDir = this.getManagedSkillsDir(agentId);
    const settings = this.readSettings(agentId);
    const skills = Array.isArray(settings.skills) ? settings.skills : [];
    if (skills.includes(managedSkillsDir)) {
      return;
    }
    this.writeSettings(agentId, { ...settings, skills: [...skills, managedSkillsDir] });
  }

  private normalizeSkillName(value: string): string {
    const name = value.trim().toLowerCase();
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) || name.length > 64) {
      throw new Error("Skill names must be 1-64 lowercase letters, numbers, or hyphen-separated words.");
    }
    return name;
  }

  /**
   * Atomic-rename with a Windows fallback: POSIX rename atomically replaces an
   * existing destination, but on Windows rename fails when the target exists, so
   * remove the target and retry. Keeps updates portable across platforms.
   */
  private atomicRename(temporaryPath: string, targetPath: string): void {
    try {
      fs.renameSync(temporaryPath, targetPath);
    } catch {
      fs.rmSync(targetPath, { force: true });
      fs.renameSync(temporaryPath, targetPath);
    }
  }

  private readManagedSkillsRegistry(agentId: string): Array<ManagedAgentSkillRecord> {
    const registryPath = this.getManagedSkillsRegistryPath(agentId);
    if (!fs.existsSync(registryPath)) {
      return [];
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(registryPath, "utf8")) as { skills?: Array<ManagedAgentSkillRecord> };
      return Array.isArray(parsed.skills) ? parsed.skills : [];
    } catch (error) {
      // A corrupt registry must not be silently treated as empty: that would let
      // subsequent writes overwrite integrity records and lose track of skills.
      throw new Error(
        `Managed skills registry for agent ${agentId} is corrupt and could not be parsed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  private writeManagedSkillsRegistry(agentId: string, skills: Array<ManagedAgentSkillRecord>): void {
    const registryPath = this.getManagedSkillsRegistryPath(agentId);
    fs.mkdirSync(path.dirname(registryPath), { recursive: true });
    const temporaryPath = `${registryPath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(temporaryPath, `${JSON.stringify({ version: 1, skills }, null, 2)}\n`, "utf8");
    this.atomicRename(temporaryPath, registryPath);
  }
}
