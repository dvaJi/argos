import { ArtifactsSection } from "./artifacts/ArtifactsSection";
import type { WorkspaceSection } from "./types";

/**
 * The Workspace screen renders whichever sections are available for its context.
 * Adding Changes/Files/Browser/Terminal later means adding one entry here and a
 * view; the shell, pills, header and back handling stay untouched.
 */
export const WORKSPACE_SECTIONS: Array<WorkspaceSection> = [
  {
    id: "artifacts",
    label: "Artifacts",
    icon: "file",
    isAvailable: ({ sessionId }) => Boolean(sessionId),
    render: (context) => <ArtifactsSection context={context} />,
  },
];
