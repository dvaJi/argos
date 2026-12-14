import { access, readdir } from "node:fs/promises";
import { builtinModules } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(scriptDir, "..");

const readJson = async (relativePath: string) =>
  JSON.parse(await Bun.file(path.join(repositoryRoot, relativePath)).text());

const assertFile = async (label: string, relativePath: string) => {
  const absolutePath = path.resolve(repositoryRoot, relativePath);
  await access(absolutePath);
  console.log(`[packaging:validate] ${label}: ${relativePath}`);
};

const rootPackage: any = await readJson("package.json");
if (rootPackage.main !== "./apps/desktop/out/main/index.js") {
  throw new Error(`Unexpected root Electron entrypoint: ${rootPackage.main}`);
}

await assertFile("Electron entrypoint", rootPackage.main);

const configPath = path.join(repositoryRoot, "apps/desktop/electron-builder.yml");
const config: any = Bun.YAML.parse(await Bun.file(configPath).text());

await assertFile("NSIS include", config.nsis.include);
await assertFile("macOS entitlements", config.mac.entitlementsInherit);
await assertFile("afterPack hook", config.afterPack);
await assertFile("afterSign hook", config.afterSign);

const generatedResourceSources = new Set(["./runtime/", "./build/bundled-plugins/", "./apps/daemon/dist/"]);

for (const resource of config.extraResources ?? []) {
  if (generatedResourceSources.has(resource.from)) continue;
  await assertFile(`extra resource ${resource.to}`, resource.from);
}

// Every bare import left external in the built main/preload bundles must be a
// declared runtime dependency of the desktop app — electron-builder only copies
// `apps/desktop/package.json#dependencies` into app.asar, so anything else
// crashes the packaged app with ERR_MODULE_NOT_FOUND at startup.
const desktopPackage: any = await readJson("apps/desktop/package.json");
const declared = new Set(Object.keys(desktopPackage.dependencies ?? {}));
const builtins = new Set(builtinModules.flatMap((name) => [name, name.replace(/^node:/, "")]));
const allowed = new Set(["electron"]);
const importPattern =
  /^\s*(?:import|export)\b[^"'\n]*?\bfrom\s*["']([^"'./][^"']*)["']|^\s*import\s*["']([^"'./][^"']*)["']|\b(?:import|require)\(\s*["']([^"'./][^"']*)["']\s*\)/gm;
const toPackageName = (specifier: string) =>
  specifier.startsWith("@") ? specifier.split("/").slice(0, 2).join("/") : specifier.split("/")[0];

const undeclared = new Map<string, string>();
for (const outDir of ["apps/desktop/out/main", "apps/desktop/out/preload"]) {
  const absoluteDir = path.join(repositoryRoot, outDir);
  for (const relativeFile of await readdir(absoluteDir, { recursive: true }).catch(() => [])) {
    if (!/\.(m?js|cjs)$/.test(relativeFile)) continue;
    const source = await Bun.file(path.join(absoluteDir, relativeFile)).text();
    for (const match of source.matchAll(importPattern)) {
      const specifier = match[1] ?? match[2] ?? match[3];
      if (specifier.startsWith("node:")) continue;
      const name = toPackageName(specifier);
      if (builtins.has(name) || allowed.has(name) || declared.has(name)) continue;
      undeclared.set(name, `${outDir}/${relativeFile}`);
    }
  }
}

if (undeclared.size > 0) {
  const details = [...undeclared].map(([name, file]) => `  - ${name} (imported by ${file})`).join("\n");
  throw new Error(
    `External imports in the desktop bundle are not declared in apps/desktop/package.json dependencies:\n${details}`,
  );
}

console.log("[packaging:validate] packaging inputs are valid");
