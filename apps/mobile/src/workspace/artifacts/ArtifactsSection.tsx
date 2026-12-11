import { useEffect, useMemo, useState } from "react";
import { artifactDisplayTitle, artifactKey, artifactTypeLabel } from "../../lib/artifacts";
import type { Artifact } from "../../lib/artifacts";
import type { WorkspaceSectionContext } from "../types";
import { ArtifactDetail } from "./ArtifactDetail";
import { ArtifactList } from "./ArtifactList";
import { useWorkspaceArtifacts } from "./useWorkspaceArtifacts";

/** Artifacts section: catalog list ⇄ one artifact, with the section header kept in the shell. */
export function ArtifactsSection({ context }: { context: WorkspaceSectionContext }) {
  const { client, sessionId, initialItem, seedArtifact, setHeader, setBackHandler } = context;
  const { artifacts, loading, error } = useWorkspaceArtifacts(client, sessionId, seedArtifact);
  const [selectedKey, setSelectedKey] = useState<string | null>(initialItem);

  const selected = useMemo(() => {
    if (!selectedKey) {
      return null;
    }
    return artifacts.find((artifact) => artifactKey(artifact) === selectedKey) ?? null;
  }, [artifacts, selectedKey]);

  useEffect(() => {
    if (selected) {
      const subtitle = [artifactTypeLabel(selected.type), selected.language].filter(Boolean).join(" · ");
      setHeader(artifactDisplayTitle(selected), subtitle);
      return;
    }
    setHeader(
      "Artifacts",
      artifacts.length > 0 ? `${artifacts.length} artifact${artifacts.length === 1 ? "" : "s"}` : null,
    );
  }, [artifacts.length, selected, setHeader]);

  useEffect(() => {
    if (!selected) {
      setBackHandler(null);
      return;
    }
    setBackHandler(() => {
      setSelectedKey(null);
      return true;
    });
    return () => setBackHandler(null);
  }, [selected, setBackHandler]);

  const open = (artifact: Artifact) => setSelectedKey(artifactKey(artifact));
  const backToList = () => setSelectedKey(null);

  if (selected) {
    return <ArtifactDetail artifact={selected} onBackToList={backToList} />;
  }
  return <ArtifactList artifacts={artifacts} loading={loading} error={error} onOpen={open} />;
}
