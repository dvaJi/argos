import type { ArtifactType } from "../lib/artifacts";
import type { IconName } from "./Icon";

/** Icon per artifact kind. SVG artifacts use the image icon. */
export function artifactIconName(type: ArtifactType): IconName {
  switch (type) {
    case "application/vnd.ant.code":
      return "code";
    case "text/markdown":
      return "markdown";
    case "text/html":
      return "html";
    case "image/svg+xml":
      return "image";
    case "application/vnd.ant.mermaid":
      return "mermaid";
    case "application/vnd.ant.react":
      return "react";
  }
}
