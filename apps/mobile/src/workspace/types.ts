import type { ReactNode } from "react";
import type { ArgosClient } from "../lib/argos";
import type { Artifact } from "../lib/artifacts";
import type { IconName } from "../ui/Icon";

export type WorkspaceSectionId = "artifacts" | "changes" | "files" | "browser" | "terminal";

export type WorkspaceSectionContext = {
  client: ArgosClient;
  /** Chat context, used by the Artifacts section. */
  sessionId: string | null;
  /** Folder context, used by future Changes/Files/Browser/Terminal sections. */
  root: string | null;
  /** Deep link into the section (artifact identifier, file path, …). */
  initialItem: string | null;
  /** Seed shown before history loads (an artifact opened from a chat card). */
  seedArtifact: Artifact | null;
  setHeader: (title: string | null, subtitle?: string | null) => void;
  /** Return true when the section consumed back (for example, detail → list). */
  setBackHandler: (handler: (() => boolean) | null) => void;
};

export type WorkspaceSection = {
  id: WorkspaceSectionId;
  label: string;
  icon: IconName;
  isAvailable: (context: { sessionId: string | null; root: string | null }) => boolean;
  render: (context: WorkspaceSectionContext) => ReactNode;
};
