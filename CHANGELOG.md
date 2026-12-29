# Changelog

## v0.15.0 (2026-12-29)

### Agents: create and edit agents through chat
- You can now create and edit Argos agents by chatting with Argos: the chat is aware of your agent settings and applies the changes for you.

### Agents: decision model as a tool
- Agent sessions can consult their configured decision model mid-run through the new `argos_decide` tool: bounded go/no-go questions answered with typed answers and probabilities. Agents without a decision model never see the tool, and the Behavior tab now always shows the Decision model picker.

### Desktop sidebar: all agents
- The sidebar now shows all agents with filtering, icons and hover details, so you can jump to any agent instead of scrolling through sessions.

### Prompt templates: reworked
- Prompt templates gain filters, categories and Create with AI, and the template picker is now reused across prompt fields.

### Triggers
- Existing triggers can be edited from Settings.
- Trigger sessions inherit the agent's permission mode instead of a fixed default.

### Performance
- Message history pages load faster: the daemon pages it with SQL keyset queries instead of offset scans.
- Android chat lists prepare rows before the native binding attaches, so scrolling starts smooth.

### Fixes
- Chat: a sent message no longer stays stuck in the queued state.
- Desktop: the session list reconciles on reconnect, window focus and polling, keeping the selected agent.
- ACP: the desktop registry seed refreshes without Agoragentic.

### Downloads
**Argos Desktop (recommended):** pick the installer for your platform.
- **Windows:** `argos-0.15.0-windows-x64.exe` / `argos-0.15.0-windows-arm64.exe`
- **macOS (Apple Silicon):** `argos-0.15.0-mac-arm64.dmg` (unsigned build)
- **Linux:** `argos-0.15.0-linux-x86_64.AppImage` / `argos-0.15.0-linux-x64.tar.gz`

**Argos Server (advanced/headless):** use the matching `argos-daemon-<os>-<arch>` binary and its SHA-256 checksum for a remote host. Desktop and Server pair using protocol version 1. Keep both on the same release. [Remote-machine setup and pairing](https://github.com/dvaJi/argos/blob/master/docs/guides/remote-machines.md)

## v0.14.0 (2026-12-14)

### Triggers: run queue and the Triggers page
- Triggers gain per-trigger concurrency: a "Runs at once" limit queues extra events oldest-first instead of failing or parallel-running, and each trigger keeps its own queue and run history across daemon restarts. A queue holds 200 events; after that webhooks answer `503` and other sources drop the event.
- The new Triggers page shows each trigger's active runs, queue and latest results, and clicking a run opens its chat directly.
- New trigger sessions now start correctly: they resolve the agent's provider and model, open in the trigger's project folder with optional per-event worktrees, and ACP agents respect `outside` trust instead of running unrestricted.
- `outside` (read-only) trigger runs are sandboxed to the session's project folder, the agent's scratch folder and installed skills: `read`, `grep`, `find` and `ls` refuse paths outside them.

### Pi packages: updates and changelogs
- Installed Pi packages can be checked against npm for newer versions, updated with one click, and their changelogs read in-app (GitHub release notes, falling back to the repository changelog and unpkg).

### New providers
- DeepInfra joins the provider list with 80 chat models from the bundled provider database (OpenAI-compatible API at `api.deepinfra.com`).
- WaveSpeed AI joins via its OpenAI-compatible LLM service, fetching the live model list for your account key.

### Mobile: full settings
- Android gets a Settings area opened from the Chats header: manage providers (API key, base URL, connection test), Argos agents, ACP agents (install, update, repair, uninstall), MCP servers, skills and the server connection.

### Fixes
- Opening a huge diff no longer freezes the app: the panel renders visible lines only, oversized diffs are skipped with an explanatory note, and failed diffs say so instead of showing "No changes".
- The Command Code agent icon is back in agent pickers (the daemon now resolves the bundled logomark that the ACP CDN does not host).

### Downloads
**Argos Desktop (recommended):** pick the installer for your platform.
- **Windows:** `argos-0.14.0-windows-x64.exe` / `argos-0.14.0-windows-arm64.exe`
- **macOS (Apple Silicon):** `argos-0.14.0-mac-arm64.dmg` (unsigned build)
- **Linux:** `argos-0.14.0-linux-x86_64.AppImage` / `argos-0.14.0-linux-x64.tar.gz`

**Argos Server (advanced/headless):** use the matching `argos-daemon-<os>-<arch>` binary and its SHA-256 checksum for a remote host. Desktop and Server pair using protocol version 1. Keep both on the same release. [Remote-machine setup and pairing](https://github.com/dvaJi/argos/blob/master/docs/guides/remote-machines.md)

## v0.13.0 (2026-12-12)

### Chat titles and agent orchestration
- New chats get a generated title from their first message instead of a truncated first line. The daemon does this for desktop, mobile, scheduled tasks, triggers and orchestrator chats, while keeping manual renames, forks and titles set by agents. ACP chats use the configured Argos model for titles.
- The orchestrator can create a session for another agent (optionally in a git worktree), wait for it to finish, fail or need the user, send messages with auto/queue/steer modes, and read or update tasks with their linked sessions. Delegation is capped at three levels and cannot drive itself or grant unrestricted permissions.
- Fixed `generateCompletion` when a system message is present, which also affected `sessions.translateText`.
- Fixed ACP image and audio prompt inputs sending a data URL instead of the raw base64 payload, which made some providers reject the request.

### More reliable turns and delivery
- Sending while a session is busy now queues the message instead of failing, including orchestrator, scheduled-task and trigger sends.
- One turn lifecycle now covers Pi and ACP: STOP and steer apply to the intended turn, a late event cannot mark a newer turn idle, and per-session locking serializes sends, stops and permission responses.
- Optional `commandId` idempotency for chat sends and queued inputs: retries return the first result, and a crash is recovered from the delivered message.
- Stream deltas replace full message snapshots for clients that opt in, with numbered changes and resume support, so long replies with images and tool output no longer resend megabytes per token. Existing clients keep receiving snapshots.
- Queued messages and command receipts survive daemon restarts. Shutdown stops new turns, boot drains recoverable queues, and an orphan sweep stops agent processes left behind by a crashed daemon.
- Idle Pi workers unload after 15 minutes with a pool cap of 8, and opted-in sessions can auto-continue once after an interrupted turn.
- Added replay tests that drive the real Pi provider, `TurnCoordinator` and session repository from synthetic worker streams.

### Triggers
- Trigger sources are now pluggable: webhook (Bearer or HMAC auth, GitHub delivery dedupe), folder watches, HTTP polling, command polling/following, and SSE/WebSocket event streams.
- Triggers gain `when` filters, `{{path}}` prompt templates, per-trigger persisted state and burst coalescing. HTTP and stream secrets can only read `ARGOS_TRIGGER_*` environment variables.
- **Breaking:** HTTP poll and event-stream triggers that reference environment variables without the `ARGOS_TRIGGER_` prefix no longer save; update saved triggers to the prefixed names.

### Mobile
- Android gets a full xterm.js terminal: tabs that survive app restarts, scrollback reattach, touch scrolling and selection, a raw keyboard key row (Esc, Tab, Ctrl/Alt, arrows and more), pinch zoom, links, paste and ordered input replay.
- The new chat screen reaches desktop parity: one composer with model, reasoning effort and mode chips, agent and project selection, current checkout, new or existing worktrees, per-ACP-agent options, provider-filtered model picker, and restored text/photos when a send fails.
- A full-screen Workspace shows chat artifacts with native code and Markdown previews plus sandboxed Android WebView previews for HTML, SVG, Mermaid and React.
- NitroUI updated to 0.6.1 with the matching navigation, renderer, links and networking packages.

### Downloads
**Argos Desktop (recommended):** pick the installer for your platform.
- **Windows:** `argos-0.13.0-windows-x64.exe` / `argos-0.13.0-windows-arm64.exe`
- **macOS (Apple Silicon):** `argos-0.13.0-mac-arm64.dmg` (unsigned build)
- **Linux:** `argos-0.13.0-linux-x86_64.AppImage` / `argos-0.13.0-linux-x64.tar.gz`

**Argos Server (advanced/headless):** use the matching `argos-daemon-<os>-<arch>` binary and its SHA-256 checksum for a remote host. Desktop and Server pair using protocol version 1. Keep both on the same release. [Remote-machine setup and pairing](https://github.com/dvaJi/argos/blob/master/docs/guides/remote-machines.md)

## v0.12.0 (2026-12-09)

### Chat and agents
- Chat groups consecutive tool calls and reasoning into a live activity summary. Streaming replies enter smoothly, and scrolling follows the reply until you take over. Mobile also animates new reply content and tool details.
- Fork an ACP chat from an assistant reply to carry the agent's context into the new chat when the agent supports forking. New ACP chats open in the selected project folder, and mobile shows ACP options before the first message.
- Pi Codemode can discover tools provided by Argos and MCP servers. Usage from Pi extensions is counted once, including when reopening a session.
- File changes opened from a chat card now select the matching file in the Diffs tab.

### Toolchains, MCP, and support
- Argos can manage Python, Bun, and Git on the daemon host and includes a sandboxed Repomix MCP server.
- MCP servers can display icons, titles, and tool hints. Streamable HTTP connections support newer stateless MCP servers.
- Report issues from inside Argos and use agent-assisted triage.
- Windows self-updates and archive-based ACP agent installs use the system archive extractor, even when Git Bash comes first on PATH.

### Downloads
**Argos Desktop (recommended):** pick the installer for your platform.
- **Windows:** `argos-0.12.0-windows-x64.exe` / `argos-0.12.0-windows-arm64.exe`
- **macOS (Apple Silicon):** `argos-0.12.0-mac-arm64.dmg` (unsigned build)
- **Linux:** `argos-0.12.0-linux-x86_64.AppImage` / `argos-0.12.0-linux-x64.tar.gz`

**Argos Server (advanced/headless):** use the matching `argos-daemon-<os>-<arch>` binary and its SHA-256 checksum for a remote host. Desktop and Server pair using protocol version 1. Keep both on the same release. [Remote-machine setup and pairing](https://github.com/dvaJi/argos/blob/master/docs/guides/remote-machines.md)

## v0.11.0 (2026-12-07)

### Remote machines stay saved
- Paired remote machines no longer disappear after a restart. The machine list, and preferences such as favorite models, theme, panel sizes and collapsed plans, are now saved on disk (`desktop-state.json` in the app data folder) instead of the window's browser storage, which was reset on every launch
- On first launch, a remote machine that went missing is restored automatically from its saved pairing (once, named after its address; you can rename it). If you paired the same machine several times, it comes back only once
- Thread sidebar snoozes and manual settle/un-settle are now stored on the machine that owns the threads, so they survive restarts. The remote machine needs this release too; until it is updated, they last only until restart and auto-archive/delete pauses while it is active

### Projects
- New **Add project** dialog in the New Thread project menu: **Clone repository…** (your GitHub repos via `gh` on the machine running Argos, GitHub search, `owner/repo` or any clone URL), **Open Folder…** and **New Project…** (optional `git init`)
- Added projects stay in the list after a reload, even before a thread uses them, and everything runs on the daemon host, so it works on remote machines

### Mobile app and push notifications
- Push notifications via [ntfy](https://ntfy.sh): turn them on from the mobile app, pick which events notify you (finished, needs input, automations) and tap a notification to open the chat
- The mobile app gains plan mode, message queueing, git changes with a diff viewer, chat search and management, photo attachments, retry/edit/undo/fork, a file browser, automations and a terminal, plus projects, prompts and a connection screen
- NitroUI 0.4 with screen transitions and no white flash between screens

### Desktop
- The onboarding tour no longer blocks mouse clicks anywhere in the window
- Page and message capture copies the visible area; the screenshot watermark and scroll stitching were removed

### Dev and packaging
- Image processing uses Bun's built-in `Bun.Image`, removing the `sharp` dependency
- Stricter lint guardrails (Cloudflare Oxlint preset, shadcn and test-honesty rules), with tests now linted too

### Downloads
**Argos Desktop (recommended):** pick the installer for your platform.
- **Windows:** `argos-0.11.0-windows-x64.exe` / `argos-0.11.0-windows-arm64.exe`
- **macOS (Apple Silicon):** `argos-0.11.0-mac-arm64.dmg` — unsigned build; right-click → **Open** on first launch
- **Linux:** `argos-0.11.0-linux-x86_64.AppImage` / `argos-0.11.0-linux-x64.tar.gz`

**Argos Server (advanced/headless):** run Argos on a remote machine with the matching `argos-daemon-<os>-<arch>` binary (SHA-256 checksums provided alongside each binary). Do not download the standalone daemon for local desktop use. See the [remote-machine guide](https://github.com/dvaJi/argos/blob/master/docs/guides/remote-machines.md) for install, pairing, and service setup (`argos-daemon update` keeps a server current). Desktop ↔ Server pairing uses **protocol version 1**; keep both sides on the same release to stay protocol-compatible. Update your servers with this release so thread sidebar state persists there.

## v0.10.0 (2026-12-03)

### Mobile app and multi-device pairing
- New mobile app under `apps/mobile` (NitroUI, Android-first; prototype) pairs with a remote Argos Server: a chats list with live refresh, new chats with any enabled agent (Argos or ACP), permission prompts answered from the phone (they survive a relaunch; stale ones show as "No longer waiting"), streaming-tolerant markdown, and the pairing token kept in the Android Keystore / iOS Keychain
- Short pairing codes: each pairing gets a `XXXX-XXXX` code (single use, 5-minute TTL) that redeems the same pairing as the full token, and `argos-daemon pair` prints a fresh code plus the addresses other devices can actually dial, so more devices join without a restart
- Sessions now record device name, platform and client kind (additive schema v5), each device can be signed out individually, and single-use event tickets authenticate WebSocket clients that cannot send headers (revocation still closes the socket)
- Security fix: loopback trust now also requires a loopback socket peer, so a LAN client can no longer gain desktop trust by sending `Host: 127.0.0.1`
- iOS is not built yet, and inline markdown styling is Android-only for now

### Agents: codemode and built-in MCP over ACP
- Pi sessions get opt-in codemode, with separate decision and image models
- ACP agents that advertise MCP-over-ACP (claude-acp, codex-acp) now receive Argos' built-in in-memory servers (built-in knowledge, web search, deep research, Artifacts) and call them back over the ACP connection; servers with invalid config are skipped instead of breaking the agent

### App updates
- The update flow covers the app itself, remote machines and ACP agents, and the "Install Update" pill no longer shows when the app is already current

### Desktop
- The tray icon shows again in packaged builds
- No duplicate window buttons when connected to a remote machine (Windows)
- Remote machines show their real connection status, and menus stay clickable over drag regions
- Switching machines no longer flashes or rescales the UI: the saved theme and font size apply before the first paint
- The welcome tour works end to end: navigation, step guides and completion
- macOS respects the system auto-play setting: animated GIFs start paused with a play badge and play on click or keyboard, including cached chat images
- Providers: refreshed models appear immediately, and model rows show their metadata

### CUA
- CUA driver updated to 0.72.0, adding `agent_display` on macOS: create, list or remove a virtual display the agent works on (asks for permission)

### Dev and packaging
- Workspace dependencies updated; the daemon build now fails with an actionable error when the musl DuckDB binding is missing on Linux installs
- Release CI warms its caches on master, and Linux `tar.gz` packaging is roughly 6x faster

### Downloads
**Argos Desktop (recommended):** pick the installer for your platform.
- **Windows:** `argos-0.10.0-windows-x64.exe` / `argos-0.10.0-windows-arm64.exe`
- **macOS (Apple Silicon):** `argos-0.10.0-mac-arm64.dmg` — unsigned build; right-click → **Open** on first launch
- **Linux:** `argos-0.10.0-linux-x86_64.AppImage` / `argos-0.10.0-linux-x64.tar.gz`

**Argos Server (advanced/headless):** run Argos on a remote machine with the matching `argos-daemon-<os>-<arch>` binary (SHA-256 checksums provided alongside each binary). Do not download the standalone daemon for local desktop use. See the [remote-machine guide](https://github.com/dvaJi/argos/blob/master/docs/guides/remote-machines.md) for install, pairing, and service setup (`argos-daemon update` keeps a server current). Desktop ↔ Server pairing uses **protocol version 1**; keep both sides on the same release to stay protocol-compatible. This release adds short pairing codes (`argos-daemon pair`) and per-device sign-out, so one server can serve desktop, browser and the first mobile prototype at once. For browser access, `argos-daemon --web` serves the UI from `argos-web.tar.gz`, which the install script places next to the binary.

## v0.9.0 (2026-12-01)

### Agent modes, plan mode and undo
- Agent modes for Pi sessions, picked from the composer: **Plan** (read-only, submits a plan), **Manual** (asks for every edit, write and command), **Auto** (default: edits inside the project and ordinary commands run unasked; critical commands and writes outside the project or to protected files ask) and **Bypass**
- Plan mode: a plan card above the composer shows steps, files, risks and verification; **Approve and run** (Auto) or **Approve, ask before edits** (Manual), **Edit** revises in place, **Exit plan** leaves it; an approved card closes when its run ends and plans no longer cover the chat
- Turn undo/redo: undo on the latest undoable user message, redo from the toast (the last 5 turns per session are kept)
- Queue centred with the composer; reorder by dragging or with ↑/↓
- Fixed stuck permission prompts (replies updated the wrong block; prompts now expire when the turn ends), prompts that only appeared after switching sessions, `planMode` being dropped on session create, and Argos guidance replacing pi's system prompt (it is appended now, so edit/write tool rules survive)
- Permission dialog shows commands, file writes and edits readably, with Deny/Allow kept on screen
- Triggers v1 (webhook and folder), cron schedules v2, restricted runs and `manual_search`
- Behaviour change: existing sessions in the old Auto become the new, freer Auto; pick Manual to keep ask-everything. Modes apply to Pi sessions only; ACP keeps its own

### MCP v2 and ACP SDK 2.8
- MCP runtime on the v2 SDK: OAuth for remote servers (opt-in per server: loopback callback, re-auth on rejected tokens, persisted discovery), task-augmented tool calls (`optional`/`required`) with live progress in chat, STOP sending `tasks/cancel`, elicitation dialogs, sampling, roots, resource templates and argument completions
- MCP tools no longer vanish after a server restart: dropped servers rejoin tool-list rebuilds, turn start gives them up to 3s to reconnect, a missing tool triggers a reconnect-and-retry, and a lost session is retried once (also fixes a crash in the task-support probe)
- Elicitation forms offer the server's allowed choices (enum, `oneOf`/`anyOf`, array items) instead of free text; sampling sends a real model id (fixes provider 422s); the MCP settings list updates in place when servers are added or edited
- ACP: URL and form elicitation, fork/archive/close/delete lifecycle, session status chip, suggestion chips, per-conversation config options and accounts in the auth dialog; sign-in answer failures now show their error
- Fixed React Compiler caching zero-argument store reads, which froze the composer on the first session rendered (ACP conversations showed the Argos model picker), the steer/queue lanes, MCP server and tool lists and the active workspace; a guard test compiles the UI with the real compiler

### Remote machines and Argos Server
- **Settings › Machines** lists This computer and every remote with an *Active* badge and **Use this machine**; the experimental sidebar gets a machine switcher, machines added in another window appear without restarting, and **Retry** re-verifies without switching
- Switching routes every window to the active machine and reloads the UI, so agents, projects, providers, models and onboarding rehydrate from the new machine; background connections to saved machines no longer hijack routing
- Fixed startup racing the remote connection (onboarding could be skipped on a machine that needs setup), a stale local connection taking routing back from the active remote, and Retry reconnecting the local daemon instead of the active machine
- Browser pairing links (`/pair?token=…`) and the plain root URL open the browser bootstrap instead of the Electron page; the standalone `argos-web.tar.gz` ships the browser UI as its root page so `argos-daemon --web` works, and the installers unpack it next to the binary

### Reliability and packaging
- Packaged desktop no longer crashes at startup with `ERR_MODULE_NOT_FOUND: tokenx`: the main bundle's externals (`tokenx`, `fflate`, `nanoid`, `zod`, `yaml`, `minimatch`) are declared in `apps/desktop`, and `packaging:validate` fails on undeclared bundle imports
- `install.sh` / `install.ps1` no longer 404 on the release tag
- The ACP auth timeout timer is cleared once auth settles, the auth elicitation Submit honours required fields, and audio blocks surface playback errors
- Thread sidebar: Working threads sort above Active (keyboard navigation and numbered shortcuts follow), and the session list scrolls between the toolbar and the bottom controls instead of clipping them

### Dev
- `knip` gates PRs (about 3.9k lines of unused files, exports and locals removed; `noUnusedLocals` on for ui/daemon/landing); CI actions on the latest Node 24 majors

### Downloads
**Argos Desktop (recommended):** pick the installer for your platform.
- **Windows:** `argos-0.9.0-windows-x64.exe` / `argos-0.9.0-windows-arm64.exe`
- **macOS (Apple Silicon):** `argos-0.9.0-mac-arm64.dmg` — unsigned build; right-click → **Open** on first launch
- **Linux:** `argos-0.9.0-linux-x86_64.AppImage` / `argos-0.9.0-linux-x64.tar.gz`

**Argos Server (advanced/headless):** run Argos on a remote machine with the matching `argos-daemon-<os>-<arch>` binary (SHA-256 checksums provided alongside each binary). Do not download the standalone daemon for local desktop use. See the [remote-machine guide](https://github.com/dvaJi/argos/blob/master/docs/guides/remote-machines.md) for install, pairing, and service setup (`argos-daemon update` keeps a server current). Desktop ↔ Server pairing uses **protocol version 1**; keep both sides on the same release to stay protocol-compatible. For browser access, `argos-daemon --web` serves the UI from `argos-web.tar.gz`, which the install script places next to the binary.

## v0.8.0 (2026-11-18)

### Composer and model picker
- One ACP control surface: the duplicated agent list and the bogus Codex label are gone from the model picker; ACP model / reasoning / permission / collaboration chips now show in the composer footer before a session starts
- New ACP option picker with All / Favorites / lab filters, search, and per-agent favorites; selects are ordered model → reasoning → permission/mode → collaboration
- Picking a model keeps the picker open, and a bottom dock exposes reasoning-effort tabs plus the access (permission) toggle; provider pills scope the list and effort/permission state stays in sync with the footer chips
- Fixed model/effort chips never appearing for slow-starting npx-launched ACP agents (e.g. Command Code) before the first message, including after a session resume
- Manually selected projects are kept when switching ACP agents

### Models and providers
- Fixed model catalogs silently going stale: the provider DB size guard rejected every upstream refresh since July; catalog-backed providers (DeepSeek, ...) now read models live, and stored remote lists auto re-fetch when empty, older than 24h, or on an older schema (15s timeout with retry back-off)
- OpenRouter catalogs include all output modalities with vision/tools/reasoning mapping, model types (decisions, embedding, rerank, image, video, tts), free flag and creation date
- Model list: compact rows, Free filter and badge, Newest sort by default; pickers default to chat models, the image-generation picker offers image models, and connection checks prefer chat models
- Default providers synced with DeepChat, with icons for the new ones
- Command Code added as a built-in ACP agent, with its brand icon

### Dev
- `bun run e2e:demo` records a scripted product demo (agent → project → model → prompt) with a visible fake cursor; `bun run demo:render` trims and exports MP4/GIF
- e2e fixture no longer picks the splash window as the main window

## v0.7.0 (2026-11-15)

### Thread sidebar, archive, and projects
- Experimental thread sidebar rewritten with t3-style shelves: Pinned / Active / Working / Snoozed / Settled. Active is an inbox sorted by return time, Working by last send; collapsed shelves keep the open thread, and settling/snoozing/archiving the open thread advances to the next one
- Configurable auto-settle, snooze presets, early wake on approval or a new failure, coloured status text, and receding quiet rows
- Thread archive: new /archive page with search, restore, delete and delete-all; settle → archive → delete timers are configurable in Settings, with auto-delete gated by a history-loss warning
- Project settings: sidebar rows show the project icon, name and branch (worktree threads fold into their repository); Settings → Projects adds name, icon, pin, archive, and a default model/workspace for new threads

### Agent settings
- ACP agents: the update toast now offers Update / Update all directly, and a new updates banner lists installed vs latest versions with a registry filter and Repair actions for failed installs; npx/uvx agents get a working Update button
- Argos agents: the editor is split into tabs with an unsaved-changes bar (Ctrl+S), per-tab dirty dots, a discard guard, and a create dialog; built-in agents show their logo read-only, with a restore action when a stored custom avatar hides it
- Fixed refetch loops that clobbered env edits and made shared panels flicker, Clear not clearing, install/repair reporting success on error, and silently swallowed load failures

### Usage dashboard and limits
- Redesigned usage dashboard: header window/provider dropdowns with a Cost | Tokens | Limits switch, provider shares beside the daily chart, a totals row and a by-model table
- New Limits view: per-provider Codex session/weekly bars with an even-pace marker, reset chip, and hover details; Claude Code session/weekly/per-model limits read via the sign-in Claude Code already stored (the token is never refreshed and errors are shown in the view)

### Decision models
- Background memory judgments and routine tool-permission prompts are routed through OpenRouter decision models, so the main model no longer burns tokens deciding housekeeping questions

### Startup and splash
- The daemon binds its port immediately and serves the UI while the backend initializes, and the shell connects on the first attempt — no more reconnect backoff after launch
- The splash stays on screen until the main window is ready (capped at 15s) and was redesigned: app icon with halo, thin progress bar driven by real progress, stage-aware status line, dark/light themes, and reduced-motion support; critical startup failures now show a failed state
- Dev: the daemon runs from a cached single-file bundle rebuilt on change, cutting ~10s of antivirus rescans off cold starts on Windows

### Dependencies and toolchain
- Electron 44 → 45, pi-coding-agent 0.85 → 1.5.2, ACP SDK 2.5, refreshed provider catalog and ACP agent registry
- Type checking now covers every workspace package via `bun check` (13 packages were previously unchecked); formatting switched to `bun fmt`
- The landing page reports errors to ErrorDX

## v0.6.0 (2026-09-19)

### Managed toolchains
- The daemon now manages Node and uv installs: pinned, SHA-256-verified downloads with atomic activation and rollback, plus a new Toolchains settings page (per-tool source, install/repair/cancel/revert, custom path)
- ACP agents and MCP stdio servers resolve npx/npm/node/uvx through the managed toolchain service (bin dirs prepended to the spawn PATH), so headless machines no longer depend on what happens to be on PATH

### Agents (ACP)
- Terminal authentication for agents that require login: sign in from a dedicated dialog with an embedded terminal, retry after failures, and resume the conversation once authenticated (agents like MiniMax Code could previously never offer their login flow)
- Uninstalling or disabling a registry agent no longer dead-ends: sessions settle first (active turns cancelled, queued inputs handled) and conversations can be moved to another agent or deleted via the transfer dialog

### Reliability
- Standalone Argos Server binaries (and the daemon bundled in installers) no longer crash at startup on machines other than the build host — a `pdf-parse-new` resolution defect that shipped broken in v0.5.0 — and `argos-daemon --version` now reports the release version
- Per-session pending-input queue limit raised from 5 to 10, so more messages can be lined up during long agent turns
- Concurrent model discovery is coalesced per provider (keyed on provider settings), and Ollama tag/ps lookups share one request instead of fanning out per caller
- Failed requests release their fetch response bodies across daemon error paths instead of leaking connections

### Thread sidebar (experiment)
- Loads older sessions on scroll, clearable search with a no-results state, and a collapsed rail mode with an attention indicator
- Keyboard navigation and Alt/Cmd+1..9 shortcut badges now target the rows actually rendered; the open session is never hidden by snooze
- Performance work: per-field selectors, memoized rows, and the per-second store tick removed

### Housekeeping
- Components and stores migrated from `useStore` to `useSelector`
- Added `fetch:acp-registry` script to refresh the bundled ACP agent registry

## v0.5.0 (2026-09-07)

### Composer
- Added model favorites: star any provider model in the composer picker and reach it from a pinned Favorites section (per-device, survives reloads)

### Reliability
- Daemon configuration is now written atomically and corrupt files are preserved with a loud log line instead of silently resetting all settings (the "lost API keys" failure mode)

### Models and agents
- Refreshed the bundled provider catalog: 216 providers (+10) and 9,658 models (+179)
- Refreshed the bundled ACP registry: 39 agents (+antigravity-acp, devin, harn)

### Developer experience
- Root `bun run typecheck` now covers `@argos/ui` (UI type errors no longer surface only in CI)
- Windows desktop test suite fully green again (CUA runtime and plugin presenter fixes); release preflight validates version metadata before building

### Housekeeping
- Archived 65+ resolved SDD issue records; `docs/issues/` now tracks only open work

## v0.4.0 (2026-09-06)

### Integrated terminal
- Added VS Code-style terminal tabs in the right dock, powered by a daemon PTY runtime (Bun.Terminal, Bun 1.4): multi-terminal tabs, gap-free scrollback replay after reloads, resize, and exit/restart — works in browser/remote mode too
- ACP agent terminals migrated from node-pty to the host PTY, fixing agent terminals on Windows
- Terminal shells are now reliably terminated when closing a tab or shutting down the daemon (interactive shells ignore SIGTERM)

### Computer use (CUA)
- The CUA plugin now runs on an embedded Rust driver runtime with on-demand supervision and fail-closed startup errors
- Added a `/computer-use` slash command and bundled the CUA runtime into Windows/Linux builds
- Re-enabled unsigned macOS arm64 builds

### Workspace and sessions
- Git worktree sessions with a worktree/branch picker, plus a trees + diffs sidepanel
- Added a usage dashboard with local harness tracking
- Turn changed-files widget, grouped turn fold blocks, and a hide-thinking setting
- The daemon recovers interrupted turns on restart and reliably delivers steering input
- Resilient daemon reconnect, session status indicators, and settings redesigns

### Chat UX
- Per-action rows in the turn fold, markdown tables, and styled inline code
- New presence animation for loading states (pixel-grid primitive)
- Composer cleanup: duplicated model/mode controls removed, ACP session controls moved to the composer footer, slimmer status bar
- Fixed a memory panel infinite loading loop and a composer that went dead after session restore

### Platform and daemon
- Daemon-hosted knowledge base and daemon-owned state (pre-v1 legacy cleanup)
- Landing page rewritten agent-first with a vgpu shader background
- Renamed the Orchestrator agent to Orchi, with a logo
- Pi 0.84.3 (compaction failure handling, PowerShell support), ACP SDK 1.4.0, Electron 44
- Stability: workspace selector render loop, `mcp.callTool` contract alignment, markdown link guards, safe agent scratch workspace fallback
- Adopted React Compiler lint rules and resolved react-doctor findings across the UI

## v0.3.0 (2026-08-10)

### Agents and orchestration
- Added a built-in orchestrator agent with self-configurable provisioning
- Hardened AI-review with deny-by-default allowlists, stdio MCP gating, rollback isolation, and a redaction allowlist
- Exposed Pi built-in tools (read, bash, edit, write, grep, find, ls) in the daemon tool catalog with a redesigned per-tool settings UI

### Desktop UI
- Redesigned entry surfaces and the remote-machine setup flow
- Migrated settings off raw Electron IPC onto typed route clients and runtime wrappers
- Restored the `@argos/ui` build (monaco-editor 0.55 pin) and swept base-ui component migrations
- Added a setting to hide the "Continued" indicator and improved think-duration formatting
- Performance pass: memoized message rows/blocks, stabilized markdown and toolbar props, reduced rate-limit interval churn

### Daemon and reliability
- Fixed scheduled tasks firing in an infinite loop for daily/weekly triggers; serialized all task mutations
- Fixed the MCP scope panel reading from the wrong store (servers added via MCP settings were invisible)
- Fixed ACP session persistence, block ordering, config UX, and icon consistency

### Security
- Strip the pairing token from the URL before any network I/O
- Return a typed failure result on non-2xx pairing-token responses
- Log corrupt credentials files instead of silent data loss

### Events
- Added six typed ArgosEvent contracts (notifications, rate-limit) as the foundation for daemon event sourcing

### Other
- Pruned ~250 dead files and orphaned dependencies (knip reports zero unused)
- Updated all monorepo dependencies to latest, including the tokenx 2.x API migration
- Audited and archived outdated documentation

## v0.2.0 (2026-07-25)

### Headless daemon and web access
- Split the desktop app into a headless Bun daemon and a shell-only Electron app; the daemon now serves the UI over HTTP
- Added a web build target and browser bootstrap entry so Argos can run in a browser or on a VPS
- Added pairing-based browser access with session auth and a pairing URL generator in settings

### Memory and knowledge
- Ported the memory subsystem with full-text search and HTTP embeddings
- Added DuckDB vector similarity search for semantic memory recall

### Cloud sync
- Added S3-compatible cloud sync with config persistence and backup operations

### ACP and MCP
- Hardened ACP v1 reliability, including SQLite session persistence
- Enabled auto-approved MCP sampling via an HTTP provider

### Agent and sessions
- Adopted the new pi agent orchestration
- Added session summary titles for easier session management
- Added a daemon connection status banner in the UI

### Other
- Migrated workspace tooling to Bun and Turbo
- Aligned contributor docs and CI with the master integration branch

## v0.1.0 (2026-07-01)

- Initial open-source release of Argos under the new identity and repository
