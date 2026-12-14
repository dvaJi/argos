import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "bun:test";
import { AcpRegistryService } from "@argos/acp-runtime";
import { DaemonAcpConfig, resolveDaemonAppRoot } from "../src/host/daemonAcpConfig";

const REPO_ROOT = path.join(import.meta.dirname, "..", "..", "..");
const DESKTOP_APP_ROOT = path.join(REPO_ROOT, "apps", "desktop");
const BUNDLED_ICON_PATH = path.join(DESKTOP_APP_ROOT, "resources", "acp-registry", "icons", "command-code.svg");
const COMMAND_CODE_ICON_URL = "https://cdn.agentclientprotocol.com/registry/v1/latest/command-code.svg";

const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

function makeTempDir(prefix: string): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  directories.push(directory);
  return directory;
}

describe("daemon ACP registry icon resolution", () => {
  it("ships the bundled command-code icon and resolves it through the registry service", async () => {
    // The ACP CDN does not host this icon yet (upstream registry lacks the
    // agent), so the bundled logomark is the only source. If this file is
    // deleted the daemon can never render the Command Code icon.
    expect(fs.existsSync(BUNDLED_ICON_PATH)).toBe(true);

    const service = new AcpRegistryService({
      userDataDir: () => makeTempDir("argos-acp-icons-"),
      appPath: () => DESKTOP_APP_ROOT,
      sanitizeSvg: (svg) => svg,
    });
    const markup = await service.getIconMarkup("command-code", COMMAND_CODE_ICON_URL);
    expect(markup?.trim().startsWith("<svg")).toBe(true);
  });

  it("resolves the daemon app root for dev and packaged layouts", () => {
    const appRoot = resolveDaemonAppRoot();
    expect(appRoot).toBeTruthy();
    expect(fs.existsSync(path.join(appRoot!, "resources", "acp-registry", "icons", "command-code.svg"))).toBe(true);
  });

  it("forwards appPath from DaemonAcpConfig so bundled markup is served", async () => {
    const fixtureRoot = makeTempDir("argos-acp-fixture-");
    const fixtureIconDir = path.join(fixtureRoot, "resources", "acp-registry", "icons");
    fs.mkdirSync(fixtureIconDir, { recursive: true });
    fs.copyFileSync(BUNDLED_ICON_PATH, path.join(fixtureIconDir, "command-code.svg"));

    const config = new DaemonAcpConfig({
      configDir: makeTempDir("argos-acp-config-"),
      dataDir: makeTempDir("argos-acp-data-"),
      appPath: () => fixtureRoot,
    });

    const markup = await config.getAcpRegistryIconMarkup("command-code", COMMAND_CODE_ICON_URL);
    expect(markup?.trim().startsWith("<svg")).toBe(true);
  });

  it("serves the bundled icon without an explicit appPath (default root resolution)", async () => {
    // Regression guard for the Command Code icon: the daemon-side registry
    // service must resolve the desktop's bundled icons by default — after the
    // daemon-owned-state refactor it lost its resource root and Command Code
    // (whose CDN icon is not hosted upstream) fell back to a letter tile.
    const config = new DaemonAcpConfig({
      configDir: makeTempDir("argos-acp-config-"),
      dataDir: makeTempDir("argos-acp-data-"),
    });

    const markup = await config.getAcpRegistryIconMarkup("command-code", COMMAND_CODE_ICON_URL);
    expect(markup?.trim().startsWith("<svg")).toBe(true);
  });
});
