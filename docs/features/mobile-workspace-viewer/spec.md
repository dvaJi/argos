# Mobile workspace viewer (artifacts first)

## User need

Artifact output from Argos agents reaches the phone as raw `<antArtifact …>` markup inside
assistant content, so it renders as text. The desktop shows artifacts, files, git changes,
a browser and a terminal in a side panel; the phone has no equivalent surface. Adding a
one-off artifact screen would repeat the same navigation work for every future tool.

## Goal

- Introduce a full-screen **Workspace** surface with a section registry.
- Ship **Artifacts** as the first section: inline cards, an artifact catalog, and a
  preview/source viewer.
- Make Changes, Files, Browser and Terminal later registry entries, not rewrites.
- Parse artifacts on the client (same tag contract as desktop), so raw markup never
  reaches Markdown and restored messages keep their artifacts.
- Preview code and Markdown natively; preview HTML, SVG, Mermaid and React in an embedded
  Android WebView. iOS (not built yet) falls back to source.

## Acceptance criteria

1. `<antArtifact>` tags in `content` blocks become artifact message parts; surrounding text
   stays Markdown; closed tags are complete, unclosed ones are `loading`; restored history
   parses identically. No raw tag leaks into a reply.
2. An artifact renders as an inline card with icon, display title, type/language and a
   loading hint; tapping it pushes `Workspace` at that artifact.
3. `Workspace` renders only available sections from a registry, owns the header and back
   handling, and lets a section consume back (detail → list → chat), including hardware
   back. Adding a section requires one registry entry and a view.
4. The Artifacts section lists one entry per identifier (newest content, newest first),
   seeded by the tapped card and kept live from `chat.stream.updated`; it covers the newest
   100 messages.
5. Detail offers Preview/Source and Copy. Code and Markdown render natively; HTML/SVG/
   Mermaid/React render in the native WebView on Android; iOS shows Source.
6. SVG previews scrub script content and run with JavaScript disabled; artifact HTML has no
   file/content access, no navigation, and http(s) links open in the system browser.
7. Unit tests cover parsing, catalog merging, chat-model parts and Markdown splitting;
   mobile typecheck and tests pass, and root format/check pass.

## Constraints

- Mobile-only: no daemon or shared-contract changes.
- Android-first, consistent with the existing `RichText` and `Device` modules; no iOS
  WebView implementation in this change.
- Mermaid/React runtimes come from pinned HTTPS CDNs; bundling them is out of scope.
- The Workspace shell must stay section-agnostic; section-specific state lives in the
  section.

## Non-goals

- Implementing Changes, Files, Browser or Terminal sections now.
- A live in-app browser or URL history.
- Offline Mermaid/React previews.
- Editing files or artifacts from the viewer.

## Open questions

None.
