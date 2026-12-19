# Replace small dependencies with built-ins

## User need

Several npm dependencies wrap a few lines of code or something the runtime already provides. Each one adds install
size, supply-chain surface and upgrade churn.

## Acceptance criteria

- `nanoid` is replaced by `randomId(size)` in `@argos/shared/id` (Web Crypto, same alphabet and default size).
- `compare-versions` is replaced by the existing `@argos/shared/semver` helpers.
- `gray-matter` is replaced by `parseFrontmatter` in `@argos/shared/frontmatter` (built on the `yaml` package we
  already ship); the desktop skill discovery worker inlines the same splitter.
- `axios` is replaced by `fetch`; the in-memory MCP servers share a small `requestJson` helper that still rejects on
  non-2xx with the status and body. The npm registry probe keeps its proxy: Bun's `fetch({ proxy })` in the daemon,
  an undici `ProxyAgent` in Electron.
- `glob` is replaced by Node's `fs.promises.glob` (Node 24 in Electron 45).
- `xml2js` is replaced by `extractXmlText` in `@argos/file-adapters/xmlText`. PPTX and OpenDocument text is now read
  paragraph by paragraph, so inline runs (`<a:r>`, `<text:span>`) stay on one line instead of being split.

## Constraints

- Shared packages run in both the Bun daemon and Electron (Node), and `@argos/ui` runs in the browser, so `Bun.*`
  APIs are only used where code is daemon-only or behind a runtime check.

## Non-goals

- `fflate`, `yaml` and `chokidar` stay: zip handling, a YAML parser and a cross-platform watcher are not worth
  owning.
- `@argos/ui` keeps its `axios` entry (referenced by its Vite `optimizeDeps`).
