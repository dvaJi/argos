import { artifactKey } from "../../lib/artifacts";
import type { Artifact } from "../../lib/artifacts";
import type { ChatMessage, MessagePart } from "../../lib/chatModel";

/** Artifacts in a message's parts, stamped with when that version was seen. */
export function collectArtifactsFromParts(parts: Array<MessagePart>, updatedAt: number): Array<Artifact> {
  const artifacts: Array<Artifact> = [];
  for (const part of parts) {
    if (part.kind === "artifact") {
      artifacts.push({ ...part.artifact, updatedAt: part.artifact.updatedAt ?? updatedAt });
    }
  }
  return artifacts;
}

/** One artifact per identifier, newest content and newest first. */
export function collectArtifacts(messages: Array<ChatMessage>): Array<Artifact> {
  let artifacts: Array<Artifact> = [];
  for (const message of messages) {
    artifacts = mergeArtifacts(artifacts, collectArtifactsFromParts(message.parts, message.createdAt ?? Date.now()));
  }
  return artifacts;
}

/** Merges catalogs; `incoming` wins for the same artifact key. */
export function mergeArtifacts(current: Array<Artifact>, incoming: Array<Artifact>): Array<Artifact> {
  const byKey = new Map<string, Artifact>();
  for (const artifact of current) {
    byKey.set(artifactKey(artifact), artifact);
  }
  for (const artifact of incoming) {
    byKey.set(artifactKey(artifact), artifact);
  }
  return [...byKey.values()].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
}
