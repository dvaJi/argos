# Plan

## Approach

### 1. Workspace route and shell

`src/screens/Workspace.tsx` owns the active section, header title/subtitle, and back
handling. Route params carry the chat (`sessionId`), folder (`root`), initial section,
artifact id and an `initialArtifact` seed. Sections register through
`src/workspace/registry.tsx`:

```ts
type WorkspaceSection = {
  id: WorkspaceSectionId;
  label: string;
  icon: IconName;
  isAvailable(ctx: { sessionId: string | null; root: string | null }): boolean;
  render(ctx: WorkspaceSectionContext): ReactNode;
};
```

`WorkspaceSectionContext` exposes the client, session/root, deep-link item, seed artifact,
`setHeader` and `setBackHandler`. The shell filters sections by availability, shows pills
only when more than one exists, and forwards hardware back through a `beforeRemove`
listener so a section can collapse a detail view before the screen pops.

### 2. Artifacts section

- `lib/artifacts.ts` ports the desktop tag parser: closed
  `/<antArtifact …>…<\/antArtifact>/`, streaming unclosed tags, attribute parsing, type
  normalization, display-title fallbacks, and preview document builders.
- `chatModel.ts` gains an `artifact` message part and parses content blocks; structured
  `artifact` metadata (if a provider sends it) makes the block the artifact.
  `artifact-thinking` shows an activity line while streaming.
- `workspace/artifacts/collectArtifacts.ts` dedupes by identifier, keeps the newest
  content and stamps `updatedAt`.
- `useWorkspaceArtifacts` loads `sessions.restore` (newest 100), subscribes to
  `chat.stream.updated`, and refreshes on `completed`/`failed`. The card seed paints
  immediately.
- `ArtifactsSection` is list ⇄ detail; it sets the shell header and registers a back
  handler that returns to the list.
- `ArtifactDetail` uses `ViewerToolbar` (Preview/Source), Copy via the Device module, and
  `CodeList`, `MarkdownBlocks`, `WebPreview`. Source caps at 200 KB, previews at 1 MB.

### 3. Reusable viewer primitives

- `CodeList` and `MarkdownBlocks` are extracted from `FileView`, which now consumes them;
  `splitBlocks` moves to `lib/markdown.ts`.
- `ViewerToolbar` is mode-agnostic for future file viewers.
- `WebPreview` wraps the native view and is ready for a future Browser section (URL +
  internal/external link handling).

### 4. Native WebView

`Modules/WebView` is an app-local Nitro renderer view (Kotlin, Android only, like
`RichText`):

- Props: `html`, `url`, `javaScriptEnabled`, `linkHandling`.
- `html` loads through `loadDataWithBaseURL("https://artifact.local/", …)`; `url` loads
  through `loadUrl`.
- File/content access off, mixed content blocked, popups off, transparent background;
  http(s) links open externally or stay internal by prop; every other scheme is blocked.
- `ViewState(webView)`; flex:1 supplies the frame.

### 5. Preview builders

- HTML: raw document, JS on.
- SVG: scrub `<script>`, `<foreignObject>`, iframes/objects/embeds, `on*` handlers and
  `javascript:`/`vbscript:`; dark centered shell; JS off.
- Mermaid: escaped source in `<pre class="mermaid">`, `mermaid@12.4.1` ESM, strict
  security, dark theme.
- React: desktop template adapted to pinned CDN URLs (React 18.3.1, ReactDOM, Babel,
  lucide, prop-types, Recharts, Tailwind), `</script` escaped, loading/error fallback.

### 6. Chat integration

`ArtifactCard` renders inside `MessageRow`; `Chat` passes `onOpenArtifact`, pushing
`Workspace` with the chat, project root and seed. New icons (`code`, `markdown`, `html`,
`mermaid`, `react`) are registered; SVG reuses `image`.

## Affected interfaces

- New mobile route `Workspace` and its params.
- `MessagePart` gains `artifact`; `ServerBlock` gains optional structured artifact metadata.
- `MessageRow` gains `onOpenArtifact`.
- `FileView` now uses shared `CodeList`/`MarkdownBlocks` (same rendering).
- No daemon, shared-contract or desktop changes.

## Compatibility

- Old messages parse exactly as before; plain content keeps whitespace so adjacent
  streaming blocks still merge.
- Artifacts without an identifier use `type:title` as the catalog key.
- The workspace stays usable if the catalog fetch fails: the seed remains and Source
  works offline.

## Test strategy

- `lib/artifacts.test.ts`: closed/unclosed/multiple/structured parsing, defaults, title
  fallbacks, SVG scrubbing, Mermaid escaping, React script escaping, previewability.
- `chatModel.test.ts`: artifact parts, raw tags gone, streaming state, restored messages,
  stable keys, artifact-thinking.
- `workspace/artifacts/collectArtifacts.test.ts`: stamping, dedupe/order, incoming wins,
  key fallbacks.
- `lib/markdown.test.ts`: `splitBlocks` fences.
- `FileView` behavior covered by typecheck and existing screens (no UI test harness).
- Native: `bun run nitro-ui prepare`, mobile `typecheck`, `bun test src`; a Gradle compile
  or device pass where a toolchain/device exists.

## Risks

- The native WebView cannot be fully validated without an Android build/device.
- Mermaid/React previews require internet; the source view remains available.
- Untrusted HTML runs JS in a hardened WebView; SVG disables JS and scrubs scripts.
- CDN runtimes can lag the desktop's bundled versions (React 18 UMD vs desktop deepcdn).
