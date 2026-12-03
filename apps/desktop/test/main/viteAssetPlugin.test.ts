import { tmpdir } from "node:os";
import { build, type Plugin, type PluginOption } from "vite";
import { parse } from "yaml";
import { describe, expect, it, vi } from "vitest";

// The desktop suite stubs `fs` and `path` globally (test/setup.ts). The Vite
// config and this test need the real ones, so they are unmocked before the
// config is imported dynamically and read through importActual.
vi.doUnmock("fs");
vi.doUnmock("node:fs");
vi.doUnmock("path");
vi.doUnmock("node:path");
const realFs = await vi.importActual<typeof import("node:fs")>("node:fs");
const realPath = await vi.importActual<typeof import("node:path")>("node:path");
const { fileURLToPath } = await vi.importActual<typeof import("node:url")>("node:url");
const { default: viteConfig } = await import("../../vite.config");

// Icons are imported with `?asset` and must end up as paths the main process
// can hand to nativeImage.createFromPath in a packaged app. That needs two
// things that both failed silently before:
//   1. the asset plugin has to resolve those imports before Vite's own asset
//      handling does (otherwise they compile to "./assets/…?asset" URL
//      strings), which only happens while it is a top-level Vite plugin;
//   2. the packager has to ship the files at app.getAppPath()/resources/…,
//      the path the plugin resolves them to.

const desktopRoot = fileURLToPath(new URL("../..", import.meta.url));

const flattenPlugins = (plugins: PluginOption[] = []): Plugin[] =>
  plugins.flat(Infinity).filter((plugin): plugin is Plugin => Boolean(plugin));

const assetPlugin = flattenPlugins(viteConfig({ mode: "production", command: "build" }).plugins).find(
  (plugin) => plugin.name === "argos:electron-asset",
);

/** Every `…?asset` import under `dir`, as absolute paths. */
function listAssetImports(dir: string): string[] {
  const imports: string[] = [];
  for (const entry of realFs.readdirSync(dir, { withFileTypes: true })) {
    const path = realPath.join(dir, entry.name);
    if (entry.isDirectory()) {
      imports.push(...listAssetImports(path));
      continue;
    }
    if (!/\.[cm]?tsx?$/.test(entry.name)) continue;
    const source = realFs.readFileSync(path, "utf8");
    for (const match of source.matchAll(/from\s+["']([^"']+)\?asset["']/g)) {
      imports.push(realPath.resolve(dir, match[1]));
    }
  }
  return imports;
}

/** Body of a RegExp for an electron-builder `files` glob (`**`, `*`, `?`, `{a,b}`). */
function globToPattern(pattern: string): string {
  let out = "";
  let i = 0;
  while (i < pattern.length) {
    const char = pattern[i];
    if (char === "*" && pattern[i + 1] === "*") {
      i += 2;
      if (pattern[i] === "/") {
        i += 1;
        out += "(?:.*/)?";
      } else {
        out += ".*";
      }
    } else if (char === "*") {
      i += 1;
      out += "[^/]*";
    } else if (char === "?") {
      i += 1;
      out += ".";
    } else if (char === "{") {
      const end = pattern.indexOf("}", i);
      out += `(?:${pattern
        .slice(i + 1, end)
        .split(",")
        .map(globToPattern)
        .join("|")})`;
      i = end + 1;
    } else {
      out += char.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      i += 1;
    }
  }
  return out;
}

const globToRegExp = (pattern: string) => new RegExp(`^${globToPattern(pattern)}$`);

describe("?asset imports", () => {
  it("are handled by a top-level Vite plugin scoped to the main environment", () => {
    // electronSimple()'s `main.plugins` are raw Rolldown plugins, consulted
    // only after Vite's resolver has already claimed .png/.ico as assets.
    expect(assetPlugin?.enforce).toBe("pre");
    expect(assetPlugin?.applyToEnvironment?.({ name: "electron_main" } as never)).toBe(true);
    expect(assetPlugin?.applyToEnvironment?.({ name: "electron_preload" } as never)).toBe(false);
  });

  it("compile to app.getAppPath()/resources paths rather than Vite asset URLs", async () => {
    const fixture = realFs.mkdtempSync(realPath.join(tmpdir(), "argos-asset-"));
    try {
      const entry = realPath.join(fixture, "entry.ts");
      realFs.writeFileSync(
        entry,
        `import trayIcon from ${JSON.stringify(realPath.join(desktopRoot, "resources", "linux_tray.png") + "?asset")};\nexport default trayIcon;\n`,
      );
      const result = await build({
        root: fixture,
        configFile: false,
        logLevel: "silent",
        publicDir: false,
        // The environment filter is covered above; this build has another name.
        plugins: [{ ...assetPlugin!, applyToEnvironment: () => true }],
        build: {
          write: false,
          minify: false,
          lib: { entry, formats: ["cjs"] },
          rollupOptions: { external: ["electron", "node:path"] },
        },
      });
      const outputs = (Array.isArray(result) ? result : [result]) as Array<{
        output: Array<{ type: string; code?: string }>;
      }>;
      const code = outputs
        .flatMap((output) => output.output)
        .filter((chunk) => chunk.type === "chunk")
        .map((chunk) => chunk.code ?? "")
        .join("\n");

      expect(code).toMatch(/getAppPath\(\), "resources\/linux_tray\.png"\)/);
      expect(code).not.toMatch(/"\.\/assets\//);
      expect(code).not.toContain("data:image");
    } finally {
      realFs.rmSync(fixture, { recursive: true, force: true });
    }
  });

  it("point only at files electron-builder ships at those paths", () => {
    const imported = listAssetImports(realPath.join(desktopRoot, "src")).map((file) =>
      realPath.relative(desktopRoot, file).split(realPath.sep).join("/"),
    );
    expect(imported.length).toBeGreaterThan(0);
    expect(imported.every((file) => file.startsWith("resources/"))).toBe(true);

    const { files } = parse(realFs.readFileSync(realPath.join(desktopRoot, "electron-builder.yml"), "utf8")) as {
      files: string[];
    };
    const includes = files.filter((pattern) => !pattern.startsWith("!")).map(globToRegExp);
    const excludes = files
      .filter((pattern) => pattern.startsWith("!"))
      .map((pattern) => globToRegExp(pattern.slice(1)));
    const shipped = (file: string) => includes.some((re) => re.test(file)) && !excludes.some((re) => re.test(file));

    expect(imported.filter((file) => !shipped(file))).toEqual([]);
  });
});
