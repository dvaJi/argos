/**
 * Parsing for the "Add project" clone flow: turns what a user types or pastes
 * (`owner/repo`, a GitHub page URL, an https/ssh clone URL) into something the
 * daemon can clone. Web-safe (no node imports): used by the UI for live
 * previews and by the daemon to validate route input.
 */

export type ParsedRepositoryInput =
  | {
      kind: "github";
      owner: string;
      repo: string;
      /** `owner/repo`, what `gh repo clone` takes. */
      nameWithOwner: string;
      cloneUrl: string;
      folderName: string;
    }
  | {
      kind: "url";
      cloneUrl: string;
      folderName: string;
    };

const GITHUB_OWNER = "[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})";
const GITHUB_REPO = "[A-Za-z0-9._-]+";

const SHORTHAND_RE = new RegExp(`^(${GITHUB_OWNER})/(${GITHUB_REPO})$`);
const GITHUB_HTTP_RE = new RegExp(
  `^(?:https?://)?(?:www\\.)?github\\.com/(${GITHUB_OWNER})/(${GITHUB_REPO})(?:[/?#].*)?$`,
  "i",
);
const GITHUB_SSH_RE = new RegExp(`^(?:ssh://)?git@github\\.com[:/](${GITHUB_OWNER})/(${GITHUB_REPO})/?$`, "i");

/** `user@host:path` (scp-like ssh syntax). */
const SCP_LIKE_RE = /^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:(?!\/\/)[^\s]+$/;
const URL_SCHEME_RE = /^(https?|ssh|git):\/\/[^\s/]+\/[^\s]+$/i;

const stripGitSuffix = (name: string): string => name.replace(/\.git$/i, "");

function github(owner: string, rawRepo: string): ParsedRepositoryInput | null {
  const repo = stripGitSuffix(rawRepo);
  if (!repo || repo === "." || repo === "..") {
    return null;
  }
  return {
    kind: "github",
    owner,
    repo,
    nameWithOwner: `${owner}/${repo}`,
    cloneUrl: `https://github.com/${owner}/${repo}.git`,
    folderName: repo,
  };
}

/** Last path segment of a clone URL without `.git`, or null if there is none. */
export function repositoryFolderName(cloneUrl: string): string | null {
  const withoutQuery = cloneUrl.replace(/[?#].*$/, "");
  const path = SCP_LIKE_RE.test(withoutQuery) ? withoutQuery.slice(withoutQuery.indexOf(":") + 1) : withoutQuery;
  const leaf = path
    .split(/[/\\:]/)
    .filter((segment) => segment.length > 0)
    .pop();
  const name = leaf ? stripGitSuffix(leaf) : "";
  return isValidProjectFolderName(name) ? name : null;
}

/**
 * Parse a repository reference. Returns null when the input is not something
 * we are willing to clone (empty, local paths, `ext::`/`file://` transports,
 * leading dashes that git would read as options).
 */
export function parseRepositoryInput(input: string): ParsedRepositoryInput | null {
  const trimmed = input.trim();
  if (!trimmed || trimmed.startsWith("-") || /\s/.test(trimmed)) {
    return null;
  }

  const shorthand = SHORTHAND_RE.exec(trimmed);
  if (shorthand) {
    return github(shorthand[1]!, shorthand[2]!);
  }

  const githubHttp = GITHUB_HTTP_RE.exec(trimmed);
  if (githubHttp) {
    return github(githubHttp[1]!, githubHttp[2]!);
  }

  const githubSsh = GITHUB_SSH_RE.exec(trimmed);
  if (githubSsh) {
    return github(githubSsh[1]!, githubSsh[2]!);
  }

  // Any other github.com URL (an owner page, a gist, …) is not a repository.
  if (/^(?:[a-z+]+:\/\/)?(?:[^@/\s]+@)?(?:www\.)?github\.com[:/]/i.test(trimmed)) {
    return null;
  }

  if (URL_SCHEME_RE.test(trimmed) || SCP_LIKE_RE.test(trimmed)) {
    const folderName = repositoryFolderName(trimmed);
    if (!folderName) {
      return null;
    }
    return { kind: "url", cloneUrl: trimmed, folderName };
  }
  return null;
}

const WINDOWS_RESERVED_RE = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;

/** A single folder name that is safe to create on any OS (no separators, no traversal). */
export function isValidProjectFolderName(name: string): boolean {
  if (!name || name.length > 255) {
    return false;
  }
  if (name === "." || name === "..") {
    return false;
  }
  if (/[<>:"/\\|?*]/.test(name)) {
    return false;
  }
  for (let index = 0; index < name.length; index++) {
    if (name.charCodeAt(index) < 0x20) {
      return false;
    }
  }
  if (/[. ]$/.test(name)) {
    return false;
  }
  if (WINDOWS_RESERVED_RE.test(name)) {
    return false;
  }
  return true;
}

/** Turn a free-form project name into a folder name (`My App` → `my-app`). */
export function projectFolderNameFromTitle(title: string): string {
  return title
    .trim()
    .toLowerCase()
    .replaceAll(/[^a-z0-9._-]+/g, "-")
    .replaceAll(/-{2,}/g, "-")
    .replaceAll(/^[-.]+|[-.]+$/g, "");
}
