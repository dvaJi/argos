import { systemTarCommand } from "@argos/backend-core/runtime/systemTar";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import {
  applyDaemonUpdate,
  applySelfUpdate,
  checkForUpdate,
  compareVersions,
  detectAsset,
  detectInstallKind,
  isSupervised,
  runSelfUpdate,
} from "../src/update";
import { resolveDaemonVersion } from "../src/version";

// Resolved dev version now reads from package.json when __DAEMON_VERSION__ is not injected.
const CURRENT = resolveDaemonVersion();

function mockFetch(handler: (url: URL) => Response): void {
  globalThis.fetch = ((url) => Promise.resolve(handler(new URL(url.toString())))) as typeof fetch;
}

describe("checkForUpdate", () => {
  it("detects a newer release", async () => {
    mockFetch(() => new Response(JSON.stringify({ tag_name: "v9.9.9", html_url: "http://x/y" }), { status: 200 }));
    const result = await checkForUpdate("0.1.0");
    expect(result?.hasUpdate).toBe(true);
    expect(result?.latest).toBe("9.9.9");
  });

  it("returns null on network error", async () => {
    globalThis.fetch = vi.fn(() => Promise.reject(new Error("offline"))) as typeof fetch;
    expect(await checkForUpdate("0.1.0")).toBeNull();
  });
});

describe("runSelfUpdate", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "argos-up-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("writes nothing when already current", async () => {
    mockFetch(() => new Response(JSON.stringify({ tag_name: `v${CURRENT}` }), { status: 200 }));
    await runSelfUpdate({ installDir: dir });
    expect(existsSync(join(dir, detectAsset().binary))).toBe(false);
  });

  it("writes the binary when the checksum matches", async () => {
    const body = "hello";
    const sha = createHash("sha256").update(body).digest("hex");
    mockFetch((url) => {
      if (url.pathname.endsWith("/releases/latest")) {
        return new Response(JSON.stringify({ tag_name: "v2.0.0", html_url: "http://x" }), { status: 200 });
      }
      if (url.pathname.endsWith(".sha256")) {
        return new Response(`${sha}  argos-daemon`, { status: 200 });
      }
      return new Response(body, { status: 200 });
    });
    await runSelfUpdate({ installDir: dir });
    expect(existsSync(join(dir, detectAsset().binary))).toBe(true);
  });

  it("aborts with exit 1 on checksum mismatch", async () => {
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error(`exit:${code ?? 0}`);
    }) as never);
    mockFetch((url) => {
      if (url.pathname.endsWith("/releases/latest")) {
        return new Response(JSON.stringify({ tag_name: "v2.0.0", html_url: "http://x" }), { status: 200 });
      }
      if (url.pathname.endsWith(".sha256")) {
        return new Response("deadbeef".repeat(16), { status: 200 });
      }
      return new Response("hello", { status: 200 });
    });
    await expect(runSelfUpdate({ installDir: dir })).rejects.toThrow("exit:1");
    exitSpy.mockRestore();
  });
});

describe("compareVersions", () => {
  it("orders semver including prereleases", () => {
    expect(compareVersions("0.9.1", "0.9.0")).toBeGreaterThan(0);
    expect(compareVersions("1.0.0", "0.10.0")).toBeGreaterThan(0);
    expect(compareVersions("0.9.0", "0.9.0")).toBe(0);
    expect(compareVersions("1.0.0", "1.0.0-beta.2")).toBeGreaterThan(0);
    expect(compareVersions("1.0.0-beta.10", "1.0.0-beta.2")).toBeGreaterThan(0);
    expect(compareVersions("v1.2.3", "1.2.3")).toBe(0);
  });

  it("returns null for non-semver versions", () => {
    expect(compareVersions("0.0.0-dev", "nightly")).toBeNull();
  });

  it("never reports an older release as an update", async () => {
    mockFetch(() => new Response(JSON.stringify({ tag_name: "v0.8.0" }), { status: 200 }));
    expect((await checkForUpdate("0.9.0"))?.hasUpdate).toBe(false);
  });
});

describe("install detection", () => {
  it("classifies bundled, standalone and source daemons", () => {
    expect(detectInstallKind({ ARGOS_DESKTOP_BOOTSTRAP: "x" }, "/opt/argos/argos-daemon")).toBe("bundled");
    expect(detectInstallKind({}, "/home/u/.argos/bin/argos-daemon")).toBe("standalone");
    expect(detectInstallKind({}, "/usr/local/bin/bun")).toBe("source");
  });

  it("treats systemd services and explicit opt-in as supervised", () => {
    expect(isSupervised({ INVOCATION_ID: "abc" })).toBe(true);
    expect(isSupervised({ ARGOS_DAEMON_SUPERVISED: "1" })).toBe(true);
    expect(isSupervised({})).toBe(false);
  });
});

describe("applySelfUpdate", () => {
  it("throws instead of exiting when the release check fails", async () => {
    globalThis.fetch = vi.fn(() => Promise.reject(new Error("offline"))) as typeof fetch;
    await expect(applySelfUpdate({ installDir: tmpdir() })).rejects.toThrow("Could not determine the latest release");
  });
});

// Binary and web UI must end up on the same version: a failed update must
// not leave a new binary next to the old web UI, since a later attempt would
// then see nothing left to update.
describe("applySelfUpdate: web UI staging", () => {
  const WEB_ASSET = "argos-web.tar.gz";
  let dir: string;

  const binaryPath = () => join(dir, detectAsset().binary);
  const indexPath = () => join(dir, "web", "index.html");
  const sha = (body: Buffer) => createHash("sha256").update(body).digest("hex");

  /** A v2.0.0 release: `assets` maps an asset name to its body (or a Response). */
  const serveRelease =
    (assets: Record<string, Buffer | Response>) =>
    (url: URL): Response => {
      if (url.pathname.endsWith("/releases/latest")) {
        return new Response(JSON.stringify({ tag_name: "v2.0.0", html_url: "http://x" }), { status: 200 });
      }
      const name = url.pathname.split("/").pop()!;
      if (name.endsWith(".sha256")) {
        const body = assets[name.slice(0, -".sha256".length)];
        return body instanceof Buffer ? new Response(`${sha(body)}  ${name}`) : new Response(null, { status: 404 });
      }
      const body = assets[name];
      if (!body) return new Response("not found", { status: 404 });
      return body instanceof Response ? body : new Response(body, { status: 200 });
    };

  const installPrevious = () => {
    writeFileSync(binaryPath(), "old");
    mkdirSync(join(dir, "web"));
    writeFileSync(indexPath(), "old web");
  };

  /** A valid web archive holding `index.html` with the given content. */
  const webArchive = (content: string): Buffer => {
    const src = mkdtempSync(join(tmpdir(), "argos-web-src-"));
    const archive = join(src, WEB_ASSET);
    try {
      writeFileSync(join(src, "index.html"), content);
      const tar = Bun.spawnSync([systemTarCommand(), "-czf", archive, "-C", src, "index.html"]);
      if (tar.exitCode !== 0) throw new Error(`tar failed: ${tar.stderr.toString()}`);
      return readFileSync(archive);
    } finally {
      rmSync(src, { recursive: true, force: true });
    }
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "argos-up-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("keeps the previous binary and web UI when the web download fails", async () => {
    installPrevious();
    mockFetch(
      serveRelease({ [detectAsset().asset]: Buffer.from("new"), [WEB_ASSET]: new Response("boom", { status: 500 }) }),
    );

    await expect(applySelfUpdate({ installDir: dir })).rejects.toThrow("Download failed (500)");

    expect(readFileSync(binaryPath(), "utf8")).toBe("old");
    expect(readFileSync(indexPath(), "utf8")).toBe("old web");
    expect(readdirSync(dir).sort()).toEqual([detectAsset().binary, "web"].sort());
  });

  it("installs the web UI together with the binary", async () => {
    installPrevious();
    mockFetch(serveRelease({ [detectAsset().asset]: Buffer.from("new"), [WEB_ASSET]: webArchive("new web") }));

    const result = await applySelfUpdate({ installDir: dir });

    expect(result.webUpdated).toBe(true);
    expect(readFileSync(binaryPath(), "utf8")).toBe("new");
    expect(readFileSync(indexPath(), "utf8")).toBe("new web");
    expect(readdirSync(dir).sort()).toEqual([detectAsset().binary, "web"].sort());
  });

  it("keeps the current web UI when the release publishes none", async () => {
    installPrevious();
    mockFetch(serveRelease({ [detectAsset().asset]: Buffer.from("new") }));

    const result = await applySelfUpdate({ installDir: dir });

    expect(result.webUpdated).toBe(false);
    expect(readFileSync(binaryPath(), "utf8")).toBe("new");
    expect(readFileSync(indexPath(), "utf8")).toBe("old web");
  });

  it("restores the previous binary when the web UI cannot be swapped in", async () => {
    installPrevious();
    // The installed web tree goes away after staging decided there was one to
    // replace, so moving it aside fails once the binary is already the new one.
    const archive = webArchive("new web");
    const release = serveRelease({ [detectAsset().asset]: Buffer.from("new"), [WEB_ASSET]: archive });
    mockFetch((url) => {
      if (url.pathname.endsWith(`/${WEB_ASSET}`)) rmSync(join(dir, "web"), { recursive: true, force: true });
      return release(url);
    });

    await expect(applySelfUpdate({ installDir: dir })).rejects.toThrow();

    expect(readFileSync(binaryPath(), "utf8")).toBe("old");
    expect(readdirSync(dir)).toEqual([detectAsset().binary]);
  });
});

describe("applyDaemonUpdate", () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });

  it("refuses to update a bundled daemon", async () => {
    process.env.ARGOS_DESKTOP_BOOTSTRAP = "secret";
    await expect(applyDaemonUpdate()).rejects.toThrow("bundled with the desktop app");
  });
});
