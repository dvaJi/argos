import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, existsSync, realpathSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { arch, platform } from "node:os";
import process from "node:process";

const pkg = await Bun.file(new URL("./package.json", import.meta.url)).json();
const version = process.env.DAEMON_VERSION || pkg.version;

const targetOS = process.env.ARGOS_TARGET_OS || platform();
const targetArch = process.env.ARGOS_TARGET_ARCH || arch();
const isWin = targetOS === "win32";
const isNativeTarget = targetOS === platform() && targetArch === arch();

// Bun 1.5 AOT compilation type-checks the program and only builds for the host
// platform. The pi worker loads user extensions and worker scripts from disk,
// so allow runtime code loading when AOT is enabled; cross-target builds keep
// the JIT-compiled executable format.
const aotFlags = isNativeTarget ? ["--aot", "--aot-allow-code-from-disk"] : [];

const duckDbBindings = [
  { os: "linux", arch: "x64", module: "@duckdb/node-bindings-linux-x64/duckdb.node" },
  { os: "linux", arch: "x64", module: "@duckdb/node-bindings-linux-x64-musl/duckdb.node" },
  { os: "linux", arch: "arm64", module: "@duckdb/node-bindings-linux-arm64/duckdb.node" },
  { os: "linux", arch: "arm64", module: "@duckdb/node-bindings-linux-arm64-musl/duckdb.node" },
  { os: "darwin", arch: "x64", module: "@duckdb/node-bindings-darwin-x64/duckdb.node" },
  { os: "darwin", arch: "arm64", module: "@duckdb/node-bindings-darwin-arm64/duckdb.node" },
  { os: "win32", arch: "x64", module: "@duckdb/node-bindings-win32-x64/duckdb.node" },
  { os: "win32", arch: "arm64", module: "@duckdb/node-bindings-win32-arm64/duckdb.node" },
];

const unsupportedDuckDbBindings = duckDbBindings.flatMap((binding) =>
  binding.os !== targetOS || binding.arch !== targetArch ? ["--external", binding.module] : [],
);

const outfile = isWin ? "dist/argos-daemon.exe" : "dist/argos-daemon";
const workerOutfile = isWin ? "dist/argos-pi-worker.exe" : "dist/argos-pi-worker";
const distDir = dirname(outfile);
const generatedEntry = ".compiled-entry.generated.ts";
const generatedDuckDbDll = ".duckdb.generated.dll";
const generatedDuckDbGlibc = ".duckdb.generated.glibc.so";
const generatedDuckDbMusl = ".duckdb.generated.musl.so";
const generatedDuckDbDylib = ".duckdb.generated.dylib";
const generatedWorker = isWin ? ".pi-worker.generated.exe" : ".pi-worker.generated";

const nodeApiEntry = fileURLToPath(import.meta.resolve("@duckdb/node-api"));
const duckDbScope = join(dirname(dirname(dirname(nodeApiEntry))), "node-bindings");
const duckDbBindingScope = dirname(realpathSync(duckDbScope));

const workerBootstrap = `import embeddedPiWorker from "./${generatedWorker}" with { type: "file" };
import { spawnSync } from "node:child_process";
import { ${isWin ? "existsSync" : "chmodSync, existsSync"}, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const workerDirectory = join(tmpdir(), "argos-pi-worker-${version}-${targetOS}-${targetArch}");
const workerExecutable = join(workerDirectory, "${isWin ? "argos-pi-worker.exe" : "argos-pi-worker"}");
mkdirSync(workerDirectory, { recursive: true });
if (!existsSync(workerExecutable)) {
  try {
    writeFileSync(workerExecutable, await Bun.file(embeddedPiWorker).bytes(), { flag: "wx", mode: 0o700 });
  } catch (error) {
    if (!existsSync(workerExecutable)) throw error;
  }
}
${isWin ? "" : "chmodSync(workerExecutable, 0o700);"}
process.env.ARGOS_PI_WORKER_PATH = workerExecutable;
if (process.argv.includes("--version")) {
  const workerCheck = spawnSync(workerExecutable, ["--version"], { windowsHide: true });
  if (workerCheck.error) throw workerCheck.error;
  if (workerCheck.status !== 0) throw new Error("Embedded Pi worker failed its startup check");
}
`;

const entrySource =
  targetOS === "win32"
    ? `${workerBootstrap}
import duckDbDll from "./${generatedDuckDbDll}" with { type: "file" };

const nativeDirectory = join(tmpdir(), "argos-duckdb-${pkg.dependencies["@duckdb/node-api"]}-${targetArch}");
const nativeDll = join(nativeDirectory, "duckdb.dll");
mkdirSync(nativeDirectory, { recursive: true });
if (!existsSync(nativeDll)) {
  try {
    writeFileSync(nativeDll, await Bun.file(duckDbDll).bytes(), { flag: "wx" });
  } catch (error) {
    if (!existsSync(nativeDll)) throw error;
  }
}
process.env.PATH = \`\${nativeDirectory};\${process.env.PATH || ""}\`;
const { runDaemonCli } = await import("./src/index.ts");
await runDaemonCli();
`
    : targetOS === "linux"
      ? `${workerBootstrap}
import glibcLibrary from "./${generatedDuckDbGlibc}" with { type: "file" };
import muslLibrary from "./${generatedDuckDbMusl}" with { type: "file" };
import { dlopen } from "bun:ffi";

const glibcReport = process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined;
const isMusl = !glibcReport?.header?.glibcVersionRuntime;
const embeddedLibrary = isMusl ? muslLibrary : glibcLibrary;
const nativeDirectory = join(
  tmpdir(),
  "argos-duckdb-${pkg.dependencies["@duckdb/node-api"]}-${targetArch}-" + (isMusl ? "musl" : "glibc"),
);
const nativeLibrary = join(nativeDirectory, "libduckdb.so");
mkdirSync(nativeDirectory, { recursive: true });
if (!existsSync(nativeLibrary)) {
  try {
    writeFileSync(nativeLibrary, await Bun.file(embeddedLibrary).bytes(), { flag: "wx", mode: 0o700 });
  } catch (error) {
    if (!existsSync(nativeLibrary)) throw error;
  }
}
const duckDbLibrary = dlopen(nativeLibrary, {
  duckdb_library_version: { args: [], returns: "ptr" },
});
const { runDaemonCli } = await import("./src/index.ts");
await runDaemonCli();
void duckDbLibrary;
`
      : targetOS === "darwin"
        ? `${workerBootstrap}
import embeddedLibrary from "./${generatedDuckDbDylib}" with { type: "file" };
import { dlopen } from "bun:ffi";

const nativeDirectory = join(tmpdir(), "argos-duckdb-${pkg.dependencies["@duckdb/node-api"]}-${targetArch}");
const nativeLibrary = join(nativeDirectory, "libduckdb.dylib");
mkdirSync(nativeDirectory, { recursive: true });
if (!existsSync(nativeLibrary)) {
  try {
    writeFileSync(nativeLibrary, await Bun.file(embeddedLibrary).bytes(), { flag: "wx", mode: 0o700 });
  } catch (error) {
    if (!existsSync(nativeLibrary)) throw error;
  }
}
const duckDbLibrary = dlopen(nativeLibrary, {
  duckdb_library_version: { args: [], returns: "ptr" },
});
const { runDaemonCli } = await import("./src/index.ts");
await runDaemonCli();
void duckDbLibrary;
`
        : `${workerBootstrap}\nconst { runDaemonCli } = await import("./src/index.ts");\nawait runDaemonCli();\n`;

/**
 * A binding package carries a `libc` field, so Bun installs only the variant
 * matching the host while the Linux daemon embeds both. `bun install
 * --frozen-lockfile --libc=*` installs every variant.
 */
const requireBindingFile = (file: string): string => {
  if (!existsSync(file)) {
    throw new Error(
      `Missing DuckDB binding ${file}. Run \`bun install --frozen-lockfile --libc=*\` (installs every libc variant), then build again.`,
    );
  }
  return file;
};

if (targetOS === "win32") {
  cpSync(
    requireBindingFile(join(duckDbBindingScope, `node-bindings-win32-${targetArch}`, "duckdb.dll")),
    generatedDuckDbDll,
  );
} else if (targetOS === "linux") {
  cpSync(
    requireBindingFile(join(duckDbBindingScope, `node-bindings-linux-${targetArch}`, "libduckdb.so")),
    generatedDuckDbGlibc,
  );
  cpSync(
    requireBindingFile(join(duckDbBindingScope, `node-bindings-linux-${targetArch}-musl`, "libduckdb.so")),
    generatedDuckDbMusl,
  );
} else if (targetOS === "darwin") {
  cpSync(
    requireBindingFile(join(duckDbBindingScope, `node-bindings-darwin-${targetArch}`, "libduckdb.dylib")),
    generatedDuckDbDylib,
  );
}
await Bun.write(generatedEntry, entrySource);

const worker = spawnSync(
  "bun",
  [
    "build",
    "--compile",
    ...aotFlags,
    "--define",
    `__DAEMON_VERSION__=${JSON.stringify(version)}`,
    "src/host/piWorker.ts",
    // pi's codemode sandbox runs its QuickJS VM in a worker thread; inside the
    // compiled executable pi loads it from this path (as pi's own binary does).
    "src/extensions/codemode/worker.ts",
    "--outfile",
    workerOutfile,
  ],
  { stdio: "inherit" },
);
if (worker.error) {
  throw worker.error;
}
if (worker.status !== 0) {
  throw new Error("Failed to build the isolated Pi worker");
}
cpSync(workerOutfile, generatedWorker);

// Bundle the provider catalog (single source: the desktop built-in) next to the
// binary so the daemon can resolve provider-db models offline (e.g. DeepSeek).
const daemonDir = import.meta.dirname;
const modelDbSrc = join(daemonDir, "..", "desktop", "resources", "model-db", "providers.json");
if (existsSync(modelDbSrc)) {
  const modelDbDestDir = join(distDir, "model-db");
  mkdirSync(modelDbDestDir, { recursive: true });
  cpSync(modelDbSrc, join(modelDbDestDir, "providers.json"));
  console.log(`Bundled provider catalog -> ${join(modelDbDestDir, "providers.json")}`);
} else {
  console.warn(`[build] Provider catalog not found at ${modelDbSrc}; daemon will rely on remote fetch.`);
}

// Bundle the ACP registry seed + bundled icons (single source: the desktop
// built-in). Curated agents like Command Code have icon URLs that the ACP CDN
// does not host yet, so the bundled icons are the only source; without them
// the daemon falls back to letter tiles. Missing resources fail the build —
// a silently broken icon/seed regression is worse than a failed release.
const acpRegistrySrc = join(daemonDir, "..", "desktop", "resources", "acp-registry");
if (!existsSync(acpRegistrySrc)) {
  throw new Error(`Missing ACP registry resources at ${acpRegistrySrc}. Run from the argos repo checkout.`);
}
const acpRegistryDest = join(distDir, "resources", "acp-registry");
mkdirSync(dirname(acpRegistryDest), { recursive: true });
cpSync(acpRegistrySrc, acpRegistryDest, { recursive: true });
console.log(`Bundled ACP registry resources -> ${acpRegistryDest}`);

const args = [
  "build",
  "--compile",
  ...aotFlags,
  // AOT executables skip .env autoloading by default; keep the daemon's
  // previous compiled-binary behavior.
  ...(isNativeTarget ? ["--compile-autoload-dotenv"] : []),
  "--define",
  `__DAEMON_VERSION__=${JSON.stringify(version)}`,
  ...unsupportedDuckDbBindings,
  generatedEntry,
  "--outfile",
  outfile,
];

const result = spawnSync("bun", args, { stdio: "inherit" });
rmSync(generatedEntry, { force: true });
rmSync(generatedDuckDbDll, { force: true });
rmSync(generatedDuckDbGlibc, { force: true });
rmSync(generatedDuckDbMusl, { force: true });
rmSync(generatedDuckDbDylib, { force: true });
rmSync(generatedWorker, { force: true });
if (result.error) {
  throw result.error;
}

if (result.status !== 0) {
  throw new Error(`Failed to build the self-contained Argos Server for ${targetOS}-${targetArch}`);
}

if (isNativeTarget) {
  const workerSmoke = spawnSync(join(process.cwd(), workerOutfile), ["--version"], {
    stdio: "inherit",
    windowsHide: true,
  });
  if (workerSmoke.error) {
    throw workerSmoke.error;
  }
  if (workerSmoke.status !== 0) {
    throw new Error("Built embedded Pi worker failed its startup smoke check");
  }
  const smoke = spawnSync(join(process.cwd(), outfile), ["--version"], {
    stdio: "inherit",
    windowsHide: true,
  });
  if (smoke.error) {
    throw smoke.error;
  }
  if (smoke.status !== 0) {
    throw new Error("Built Argos Server failed its startup smoke check");
  }
}
