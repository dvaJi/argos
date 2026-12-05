/** Minimal semver ordering shared by the daemon updater and the UI update center. */

type ParsedVersion = { core: Array<number>; prerelease: Array<string> };

const parseVersion = (version: string): ParsedVersion | null => {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/.exec(version.trim());
  if (!match) {
    return null;
  }
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4] ? match[4].split(".") : [],
  };
};

/**
 * Semver ordering (major.minor.patch, then prerelease < release). Returns null
 * when either side isn't a semver string, so callers never treat an
 * unparseable dev build as "older" and offer a downgrade.
 */
export function compareVersions(a: string, b: string): number | null {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) {
    return null;
  }
  for (let i = 0; i < 3; i += 1) {
    if (left.core[i] !== right.core[i]) {
      return left.core[i] - right.core[i];
    }
  }
  if (left.prerelease.length === 0 || right.prerelease.length === 0) {
    return right.prerelease.length - left.prerelease.length;
  }
  const length = Math.max(left.prerelease.length, right.prerelease.length);
  for (let i = 0; i < length; i += 1) {
    const l = left.prerelease[i];
    const r = right.prerelease[i];
    if (l === undefined) {
      return -1;
    }
    if (r === undefined) {
      return 1;
    }
    if (l === r) {
      continue;
    }
    const ln = /^\d+$/.test(l) ? Number(l) : null;
    const rn = /^\d+$/.test(r) ? Number(r) : null;
    if (ln !== null && rn !== null) {
      return ln - rn;
    }
    if (ln !== null) {
      return -1;
    }
    if (rn !== null) {
      return 1;
    }
    return l < r ? -1 : 1;
  }
  return 0;
}

/** True when `latest` is a strictly newer semver than `current`. */
export const isNewerVersion = (latest: string, current: string): boolean => (compareVersions(latest, current) ?? 0) > 0;
