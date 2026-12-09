import type { ToolchainArchive } from "./types";

/**
 * Managed-install catalog. Pins carry real SHA-256 digests captured from the
 * official release artifacts:
 * - Node from https://nodejs.org/dist/<pin>/SHASUMS256.txt
 * - uv from the GitHub release artifacts for the pin.
 * - Bun from https://github.com/oven-sh/bun/releases/download/bun-v<pin>/SHASUMS256.txt
 * - MinGit (Windows only) from the git-for-windows release notes' SHA-256 table.
 *
 * uv and Bun archive filenames do not embed the version, so a pin bump without
 * fresh hashes would pass compile-time checks and fail at first install — the
 * catalog tests therefore assert every pin has complete non-empty hashes.
 *
 * Python has no archive here: `uv python install` fetches a
 * python-build-standalone build and verifies its pinned hash itself.
 * ripgrep has no managed pin: the bundled seed plus system installs cover it.
 * Git is only managed on Windows (MinGit); elsewhere the system git is used.
 */

export const NODE_PIN = "v24.18.0";
export const UV_PIN = "0.9.18";
/** Matches the repo's `packageManager` Bun. */
export const BUN_PIN = "1.4.4";
export const GIT_PIN = "2.56.1.2";
/** A minor version: uv picks the newest verified patch release of it. */
export const PYTHON_PIN = "3.12";

const NODE_DIST_BASE = "https://nodejs.org/dist";
const UV_RELEASE_BASE = "https://github.com/astral-sh/uv/releases/download";
const BUN_RELEASE_BASE = "https://github.com/oven-sh/bun/releases/download";
const GIT_RELEASE_BASE = "https://github.com/git-for-windows/git/releases/download";

type PlatformKey = string;

const NODE_ARCHIVES: Record<string, Record<PlatformKey, ToolchainArchive>> = {
  [NODE_PIN]: {
    "win32-x64": {
      filename: `node-${NODE_PIN}-win-x64.zip`,
      url: `${NODE_DIST_BASE}/${NODE_PIN}/node-${NODE_PIN}-win-x64.zip`,
      sha256: "0ae68406b42d7725661da979b1403ec9926da205c6770827f33aac9d8f26e821",
    },
    "win32-arm64": {
      filename: `node-${NODE_PIN}-win-arm64.zip`,
      url: `${NODE_DIST_BASE}/${NODE_PIN}/node-${NODE_PIN}-win-arm64.zip`,
      sha256: "f274669adb93b1fd0fbf8f21fd078609e9dcc84333d4f2718d2dde3f9a161a01",
    },
    "darwin-arm64": {
      filename: `node-${NODE_PIN}-darwin-arm64.tar.gz`,
      url: `${NODE_DIST_BASE}/${NODE_PIN}/node-${NODE_PIN}-darwin-arm64.tar.gz`,
      sha256: "e1a97e14c99c803e96c7339403282ea05a499c32f8d83defe9ef5ec66f979ed1",
    },
    "darwin-x64": {
      filename: `node-${NODE_PIN}-darwin-x64.tar.gz`,
      url: `${NODE_DIST_BASE}/${NODE_PIN}/node-${NODE_PIN}-darwin-x64.tar.gz`,
      sha256: "dfd0dbd3e721503434df7b7205e719f61b3a3a31b2bcf9729b8b91fea240f080",
    },
    "linux-x64": {
      filename: `node-${NODE_PIN}-linux-x64.tar.gz`,
      url: `${NODE_DIST_BASE}/${NODE_PIN}/node-${NODE_PIN}-linux-x64.tar.gz`,
      sha256: "783130984963db7ba9cbd01089eaf2c2efb055c7c1693c943174b967b3050cb8",
    },
    "linux-arm64": {
      filename: `node-${NODE_PIN}-linux-arm64.tar.gz`,
      url: `${NODE_DIST_BASE}/${NODE_PIN}/node-${NODE_PIN}-linux-arm64.tar.gz`,
      sha256: "6b4484c2190274175df9aa8f28e2d758a819cb1c1fe6ab481e2f95b463ab8508",
    },
  },
};

const UV_ARCHIVES: Record<string, Record<PlatformKey, ToolchainArchive>> = {
  [UV_PIN]: {
    "win32-x64": {
      filename: "uv-x86_64-pc-windows-msvc.zip",
      url: `${UV_RELEASE_BASE}/${UV_PIN}/uv-x86_64-pc-windows-msvc.zip`,
      sha256: "28cbe5d30907a774bfe27a517a39b494ec6f7d3816bda8bbf6f9645490449182",
    },
    "win32-arm64": {
      filename: "uv-aarch64-pc-windows-msvc.zip",
      url: `${UV_RELEASE_BASE}/${UV_PIN}/uv-aarch64-pc-windows-msvc.zip`,
      sha256: "fadb43ba13091f44e1786fc3967e65c7786d86192aa205d718307c649927cfc2",
    },
    "darwin-arm64": {
      filename: "uv-aarch64-apple-darwin.tar.gz",
      url: `${UV_RELEASE_BASE}/${UV_PIN}/uv-aarch64-apple-darwin.tar.gz`,
      sha256: "dc3bee4abbb3bac267a3985a23ea7617d19d41ff381dbaf560ba415ad65af68f",
    },
    "darwin-x64": {
      filename: "uv-x86_64-apple-darwin.tar.gz",
      url: `${UV_RELEASE_BASE}/${UV_PIN}/uv-x86_64-apple-darwin.tar.gz`,
      sha256: "f86836c637333c65bbc7902acc9c49888eef9fbd15dccbc1946b10e30b041073",
    },
    "linux-x64": {
      filename: "uv-x86_64-unknown-linux-gnu.tar.gz",
      url: `${UV_RELEASE_BASE}/${UV_PIN}/uv-x86_64-unknown-linux-gnu.tar.gz`,
      sha256: "c2def3db178ade63933fa15ffc96e882c196ce53e06173dcee05b36c5f6f68f5",
    },
    "linux-arm64": {
      filename: "uv-aarch64-unknown-linux-gnu.tar.gz",
      url: `${UV_RELEASE_BASE}/${UV_PIN}/uv-aarch64-unknown-linux-gnu.tar.gz`,
      sha256: "f8e23ec786b18660ade6b033b6191b7e9c283c872eeb8c4531d56a873decf160",
    },
  },
};

const bunAsset = (asset: string, sha256: string): ToolchainArchive => ({
  filename: `bun-${BUN_PIN}-${asset}`,
  url: `${BUN_RELEASE_BASE}/bun-v${BUN_PIN}/${asset}`,
  sha256,
});

const BUN_ARCHIVES: Record<string, Record<PlatformKey, ToolchainArchive>> = {
  [BUN_PIN]: {
    "win32-x64": bunAsset("bun-windows-x64.zip", "cd2c0fccc78f3ede1f50ca827a15f063eda13d4d150a3d0674f4f6e323d864a5"),
    "win32-arm64": bunAsset(
      "bun-windows-aarch64.zip",
      "2d57a0eec0cb44d95c918c3f9734f60455a1306ae5085d76fc68f44e3ee30d09",
    ),
    "darwin-arm64": bunAsset(
      "bun-darwin-aarch64.zip",
      "c240d7f0ccb90c263a849fcdb09b7ee62630d921348ed6aafda86b9d577bc510",
    ),
    "darwin-x64": bunAsset("bun-darwin-x64.zip", "50a3491f73abc2fe81673171a85762d3bc2cc1680ccecadd983de99adf77977e"),
    "linux-x64": bunAsset("bun-linux-x64.zip", "bf8ccbfb2b0b80159e0f9a6d15c55317add8077534dbc6130a3edb52fccb395c"),
    "linux-arm64": bunAsset(
      "bun-linux-aarch64.zip",
      "baa6bb36f51d6e58561e02bbea825038a9df454f673d6d776e8bbf86f8c7850e",
    ),
  },
};

const GIT_ARCHIVES: Record<string, Record<PlatformKey, ToolchainArchive>> = {
  [GIT_PIN]: {
    "win32-x64": {
      filename: `MinGit-${GIT_PIN}-64-bit.zip`,
      url: `${GIT_RELEASE_BASE}/v2.56.1.windows.2/MinGit-${GIT_PIN}-64-bit.zip`,
      sha256: "e9a9cad9be796c049d2bf709aadb728d85615011675b8e0c67548bda66f30d28",
    },
    "win32-arm64": {
      filename: `MinGit-${GIT_PIN}-arm64.zip`,
      url: `${GIT_RELEASE_BASE}/v2.56.1.windows.2/MinGit-${GIT_PIN}-arm64.zip`,
      sha256: "84ae1d8b39131a6ad363004a3681cc9fa7490ce8eb82bc4f956fa047a2701caf",
    },
  },
};

/** Tools installed from a verified archive (Python installs through uv instead). */
export type ArchiveToolchain = "node" | "uv" | "bun" | "git";

const ARCHIVE_TABLES: Record<ArchiveToolchain, Record<PlatformKey, ToolchainArchive> | undefined> = {
  node: NODE_ARCHIVES[NODE_PIN],
  uv: UV_ARCHIVES[UV_PIN],
  bun: BUN_ARCHIVES[BUN_PIN],
  git: GIT_ARCHIVES[GIT_PIN],
};

const PINS: Record<ArchiveToolchain | "python", string> = {
  node: NODE_PIN,
  uv: UV_PIN,
  bun: BUN_PIN,
  git: GIT_PIN,
  python: PYTHON_PIN,
};

function platformArchKey(): PlatformKey {
  return `${process.platform}-${process.arch}`;
}

/** Managed archive for the current platform, or null when the tool has no pin. */
export function archiveFor(tool: ArchiveToolchain, key: PlatformKey = platformArchKey()): ToolchainArchive | null {
  return ARCHIVE_TABLES[tool]?.[key] ?? null;
}

export function pinFor(tool: ArchiveToolchain | "python"): string {
  return PINS[tool];
}

/** Every catalogued archive, for the catalog completeness test. */
export function allArchives(): Array<{ tool: ArchiveToolchain; platform: PlatformKey; archive: ToolchainArchive }> {
  return (Object.keys(ARCHIVE_TABLES) as Array<ArchiveToolchain>).flatMap((tool) =>
    Object.entries(ARCHIVE_TABLES[tool] ?? {}).map(([platform, archive]) => ({ tool, platform, archive })),
  );
}
