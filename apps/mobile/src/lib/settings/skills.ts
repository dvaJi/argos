// Skills installed on the server.
import type { RouteClient } from "./shared";
import { SLOW_MS } from "./shared";

type RawSkill = {
  name: string;
  description?: string;
  category?: string | null;
  source?: "builtin" | "global" | "external";
  sourceLabel?: string;
  ownerPluginId?: string;
};
type InstallResult = { success: boolean; error?: string; errorCode?: string; skillName?: string };

export type Skill = { name: string; description: string; origin: string | null; removable: boolean };

export function toSkill(raw: RawSkill): Skill {
  const origin = raw.ownerPluginId
    ? "From a plugin"
    : raw.source === "builtin"
      ? "Built in"
      : raw.source === "external"
        ? `From ${raw.sourceLabel ?? "another app"}`
        : null;
  return {
    name: raw.name,
    description: raw.description?.trim() ?? "",
    origin,
    // The server removes `<skills folder>/<name>`, so only skills it keeps right there can go.
    removable: origin === null && !raw.category,
  };
}

export async function listSkills(client: RouteClient): Promise<Array<Skill>> {
  const { skills } = await client.route<{ skills: Array<RawSkill> }>("skills.listMetadata", {});
  return skills.map(toSkill).sort((a, b) => a.name.localeCompare(b.name));
}

export async function readSkill(client: RouteClient, name: string): Promise<string> {
  try {
    return (await client.route<{ content: string }>("skills.readSkillFile", { name })).content;
  } catch (error) {
    // Servers up to 0.13.0 list skills but don't answer this route.
    if (error instanceof Error && error.message.includes("not available")) {
      throw new Error("This server is too old to show a skill's text. Update it in Settings → Server.");
    }
    throw error;
  }
}

/** A SKILL.md without its front matter, which repeats the name and description. */
export const skillBody = (content: string): string => content.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "").trim();

/** `conflict`: a skill with that name exists; install again with `overwrite` to replace it. */
export async function installSkill(
  client: RouteClient,
  url: string,
  overwrite = false,
): Promise<{ kind: "installed"; name: string } | { kind: "conflict" }> {
  const { result } = await client.route<{ result: InstallResult }>(
    "skills.installFromUrl",
    { url: url.trim(), options: { overwrite } },
    SLOW_MS,
  );
  if (result.success) {
    return { kind: "installed", name: result.skillName ?? "The skill" };
  }
  if (result.errorCode === "conflict") {
    return { kind: "conflict" };
  }
  throw new Error(result.error || "Couldn't install the skill.");
}

export async function removeSkill(client: RouteClient, name: string): Promise<void> {
  const { result } = await client.route<{ result: InstallResult }>("skills.uninstall", { name });
  if (!result.success) {
    throw new Error(result.error || "Couldn't remove the skill.");
  }
}
