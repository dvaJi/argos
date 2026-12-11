// Artifacts travel as <antArtifact> tags inside assistant content blocks (see the
// desktop's useArtifacts). The mobile client parses them so raw tags never reach
// Markdown, and so each artifact can open in the Workspace viewer.

import { colors } from "../ui/theme";

export const ARTIFACT_TYPES = [
  "application/vnd.ant.code",
  "text/markdown",
  "text/html",
  "image/svg+xml",
  "application/vnd.ant.mermaid",
  "application/vnd.ant.react",
] as const;

export type ArtifactType = (typeof ARTIFACT_TYPES)[number];

export type Artifact = {
  identifier: string;
  title: string;
  type: ArtifactType;
  language?: string;
  content: string;
  loading: boolean;
  /** Set by the catalog: when this version was last seen (ms). */
  updatedAt?: number;
};

export type ArtifactMetadata = {
  identifier?: string;
  title?: string;
  type?: string;
  language?: string;
};

/** Stable catalog key: the identifier, or type + title for artifacts without one. */
export function artifactKey(artifact: Pick<Artifact, "identifier" | "type" | "title">): string {
  return artifact.identifier || `${artifact.type}:${artifact.title}`;
}

export type ArtifactContentPart = { kind: "text"; text: string } | { kind: "artifact"; artifact: Artifact };

const CLOSED_ARTIFACT = /<antArtifact\s+([^>]*)>([\s\S]*?)<\/antArtifact>/;
const OPEN_ARTIFACT = /<antArtifact\s+([^>]*)>/;
const ATTRIBUTE = /([\w-]+)="([^"]*)"/g;

function parseAttributes(source: string | undefined): Record<string, string> {
  const attributes: Record<string, string> = {};
  if (!source) {
    return attributes;
  }
  ATTRIBUTE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ATTRIBUTE.exec(source)) !== null) {
    attributes[match[1]] = match[2];
  }
  return attributes;
}

function normalizeType(value: string | undefined): ArtifactType {
  if (value && (ARTIFACT_TYPES as ReadonlyArray<string>).includes(value)) {
    return value as ArtifactType;
  }
  // A missing type is Markdown (the desktop default); an unknown one is safer as code.
  return value ? "application/vnd.ant.code" : "text/markdown";
}

function toArtifact(metadata: ArtifactMetadata, content: string, loading: boolean): Artifact {
  return {
    identifier: metadata.identifier ?? "",
    title: metadata.title ?? "",
    type: normalizeType(metadata.type),
    language: metadata.language,
    content,
    loading,
  };
}

/**
 * Splits one content block into Markdown text and artifacts, preserving order.
 * A closed artifact is complete; an unclosed one is still streaming and takes the
 * rest of the block. Structured `artifact` metadata (when a provider sends it)
 * makes the whole block the artifact.
 */
export function parseArtifactContent(
  content: string,
  status: string | undefined,
  metadata?: ArtifactMetadata | null,
): Array<ArtifactContentPart> {
  const blockLoading = status === "loading" || status === "pending";
  if (metadata) {
    return [{ kind: "artifact", artifact: toArtifact(metadata, content, blockLoading) }];
  }
  if (!content) {
    return [];
  }

  const parts: Array<ArtifactContentPart> = [];
  let position = 0;
  while (position < content.length) {
    const rest = content.slice(position);
    const closed = CLOSED_ARTIFACT.exec(rest);
    const open = OPEN_ARTIFACT.exec(rest);
    let match: RegExpExecArray | null = null;
    let isClosed = false;
    if (closed && open) {
      // The open regex also matches a closed tag's start; prefer the complete one.
      if (closed.index <= open.index) {
        match = closed;
        isClosed = true;
      } else {
        match = open;
      }
    } else if (closed) {
      match = closed;
      isClosed = true;
    } else {
      match = open;
    }
    if (!match) {
      pushText(parts, rest);
      break;
    }

    if (match.index > 0) {
      pushText(parts, rest.slice(0, match.index));
    }
    const attributes = parseAttributes(match[1]);
    const body = isClosed ? match[2] : rest.slice(match.index + match[0].length);
    parts.push({
      kind: "artifact",
      artifact: toArtifact(attributes, body.trim(), !isClosed),
    });
    if (!isClosed) {
      break;
    }
    position += match.index + match[0].length;
  }
  return parts;
}

function pushText(parts: Array<ArtifactContentPart>, value: string) {
  const text = value.trim();
  if (text) {
    parts.push({ kind: "text", text });
  }
}

export function artifactTypeLabel(type: ArtifactType): string {
  switch (type) {
    case "application/vnd.ant.code":
      return "Code";
    case "text/markdown":
      return "Markdown";
    case "text/html":
      return "HTML";
    case "image/svg+xml":
      return "SVG";
    case "application/vnd.ant.mermaid":
      return "Mermaid";
    case "application/vnd.ant.react":
      return "React";
  }
}

/** The artifact's title, or a readable fallback derived from its content. */
export function artifactDisplayTitle(artifact: Pick<Artifact, "title" | "type" | "content">): string {
  const title = artifact.title.trim();
  if (title) {
    return title;
  }
  switch (artifact.type) {
    case "text/markdown":
      return artifact.content.match(/^#\s+(.+)$/m)?.[1]?.trim() || "Markdown document";
    case "text/html":
      return htmlTitle(artifact.content) || "HTML document";
    case "image/svg+xml":
      return "SVG image";
    case "application/vnd.ant.mermaid":
      return mermaidTitle(artifact.content);
    case "application/vnd.ant.react":
      return "React component";
    case "application/vnd.ant.code":
      return codeTitle(artifact.content);
  }
}

function htmlTitle(content: string): string | null {
  const raw =
    content.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? content.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1];
  const text = raw?.replaceAll(/<[^>]+>/g, "").trim();
  return text || null;
}

function mermaidTitle(content: string): string {
  const first = content.trim().split("\n")[0]?.toLowerCase() ?? "";
  const kind =
    first.includes("flowchart") || first.includes("graph")
      ? "Flowchart"
      : first.includes("sequencediagram")
        ? "Sequence diagram"
        : first.includes("classdiagram")
          ? "Class diagram"
          : first.includes("statediagram")
            ? "State diagram"
            : first.includes("erdiagram")
              ? "ER diagram"
              : first.includes("gantt")
                ? "Gantt chart"
                : first.includes("pie")
                  ? "Pie chart"
                  : "Mermaid diagram";
  const label = content.match(/\w+\s*(?:\[|\()["']?([^\])"']+)/)?.[1]?.trim();
  return label || kind;
}

function codeTitle(content: string): string {
  for (const line of content.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }
    if (/^(\/\/|#|\/\*|"""|''')/.test(trimmed)) {
      const comment = trimmed.replace(/^[/#*\s"']+/, "").trim();
      if (comment.length > 1) {
        return comment;
      }
    }
    break;
  }
  const fn = content.match(/(?:function|def|func)\s+([A-Za-z_]\w*)\s*\(/);
  if (fn) {
    return `${humanize(fn[1])} function`;
  }
  const cls = content.match(/class\s+([A-Za-z_]\w*)/);
  if (cls) {
    return `${humanize(cls[1])} class`;
  }
  return "Code snippet";
}

function humanize(value: string): string {
  return value
    .replaceAll("_", " ")
    .replaceAll(/([A-Z])/g, " $1")
    .trim();
}

/** Types that open with a Preview tab (Markdown renders natively; the rest use the WebView). */
export function hasArtifactPreview(type: ArtifactType): boolean {
  return type !== "application/vnd.ant.code";
}

/** Types whose preview needs the native WebView. */
export function hasWebPreview(type: ArtifactType): boolean {
  return (
    type === "text/html" ||
    type === "image/svg+xml" ||
    type === "application/vnd.ant.mermaid" ||
    type === "application/vnd.ant.react"
  );
}

export type ArtifactPreview = {
  html: string;
  javaScriptEnabled: boolean;
};

/** Builds the document the WebView renders for HTML/SVG/Mermaid/React artifacts. */
export function buildArtifactPreview(artifact: Artifact): ArtifactPreview | null {
  switch (artifact.type) {
    case "text/html":
      return { html: artifact.content, javaScriptEnabled: true };
    case "image/svg+xml":
      return { html: svgDocument(artifact.content), javaScriptEnabled: false };
    case "application/vnd.ant.mermaid":
      return { html: mermaidDocument(artifact.content), javaScriptEnabled: true };
    case "application/vnd.ant.react":
      return { html: reactDocument(artifact.title, artifact.content), javaScriptEnabled: true };
    default:
      return null;
  }
}

const DARK_BACKGROUND = colors.background;
const TEXT_COLOR = colors.text;
const MUTED_COLOR = colors.textMuted;
const DANGER_COLOR = colors.danger;
const LINK_COLOR = colors.link;

function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function documentShell(body: string, head = ""): string {
  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <style>
      * { box-sizing: border-box; }
      html, body { margin: 0; padding: 0; min-height: 100%; background: ${DARK_BACKGROUND}; color: ${TEXT_COLOR}; font-family: system-ui, -apple-system, sans-serif; }
      a { color: ${LINK_COLOR}; }
      .status { padding: 24px; text-align: center; color: ${MUTED_COLOR}; font-size: 14px; }
      .status[data-error="true"] { color: ${DANGER_COLOR}; }
    </style>
    ${head}
  </head>
  <body>${body}</body>
</html>`;
}

/** Conservative scrub; SVG previews also run with JavaScript disabled. */
export function sanitizeSvg(content: string): string {
  return content
    .replaceAll(/<script[\s\S]*?<\/script>/gi, "")
    .replaceAll(/<foreignObject[\s\S]*?<\/foreignObject>/gi, "")
    .replaceAll(/<iframe[\s\S]*?<\/iframe>/gi, "")
    .replaceAll(/<object[\s\S]*?<\/object>/gi, "")
    .replaceAll(/<embed\b[^>]*>/gi, "")
    .replaceAll(/\son\w+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replaceAll(/(?:javascript|vbscript)\s*:/gi, "");
}

function svgDocument(content: string): string {
  return documentShell(
    `<div class="wrap">${sanitizeSvg(content)}</div>`,
    `<style>
      body { display: flex; align-items: center; justify-content: center; padding: 16px; }
      .wrap { width: 100%; height: 100%; display: flex; align-items: center; justify-content: center; }
      svg { max-width: 100%; max-height: 100%; width: auto; height: auto; }
    </style>`,
  );
}

function mermaidDocument(content: string): string {
  return documentShell(
    `<div id="status" class="status">Rendering diagram…</div>
     <pre class="mermaid" style="margin:0;padding:16px;display:flex;justify-content:center;background:transparent">${escapeHtml(content)}</pre>
     <script type="module">
       const status = document.getElementById("status");
       try {
         const { default: mermaid } = await import("https://cdn.jsdelivr.net/npm/mermaid@12.4.1/dist/mermaid.esm.min.mjs");
         mermaid.initialize({ startOnLoad: false, theme: "dark", securityLevel: "strict", layout: "dagre", look: "classic" });
         await mermaid.run({ querySelector: ".mermaid" });
         status?.remove();
       } catch (error) {
         if (status) {
           status.textContent = "Could not load the diagram renderer. Check your connection.";
           status.dataset.error = "true";
         }
       }
     </script>`,
  );
}

function reactDocument(title: string, code: string): string {
  const safeTitle = escapeHtml(title || "React component");
  const safeCode = code.replaceAll(/<\/script/gi, String.raw`<\/script`);
  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${safeTitle}</title>
    <script src="https://unpkg.com/react@18.3.1/umd/react.production.min.js"></script>
    <script src="https://unpkg.com/react-dom@18.3.1/umd/react-dom.production.min.js"></script>
    <script src="https://unpkg.com/@babel/standalone@7.26.4/babel.min.js"></script>
    <script src="https://unpkg.com/lucide@latest/dist/umd/lucide.js"></script>
    <script src="https://unpkg.com/prop-types@15.8.1/prop-types.min.js"></script>
    <script src="https://unpkg.com/recharts@2.15.0/umd/Recharts.min.js"></script>
    <link href="https://cdn.tailwindcss.com/3.4.17" rel="stylesheet" />
    <style>
      * { margin: 0; padding: 0; box-sizing: border-box; }
      html, body { min-height: 100%; font-family: system-ui, -apple-system, sans-serif; }
      img { max-width: 100%; height: auto; }
      a { text-decoration: none; color: inherit; }
      .status { padding: 24px; text-align: center; color: ${MUTED_COLOR}; font-size: 14px; }
      .status[data-error="true"] { color: ${DANGER_COLOR}; }
    </style>
  </head>
  <body>
    <div id="status" class="status">Loading preview…</div>
    <div id="root"></div>
    <script>
      window.setTimeout(function () {
        if (!window.React) {
          var status = document.getElementById("status");
          if (status) {
            status.textContent = "Could not load the preview runtime. Check your connection.";
            status.dataset.error = "true";
          }
        }
      }, 8000);
    </script>
    <script type="text/babel">
      ${safeCode}
      if (window.lucide && window.lucide.createIcons) { window.lucide.createIcons(); }
      var status = document.getElementById("status");
      if (status) { status.remove(); }
    </script>
  </body>
</html>`;
}
