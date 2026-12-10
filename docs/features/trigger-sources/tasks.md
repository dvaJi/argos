# Trigger sources — tasks

- [x] Extend `@argos/shared/triggers` with `http`, `command`, and `stream` types, config, `when`, and `lastEventAt`.
- [x] Extend the route contract with the new config fields, per-type required fields, and the command-owner rule.
- [x] Add the adapter contract, registry, and shared event helpers.
- [x] Port `folder` and `webhook` to adapters.
- [x] Add GitHub HMAC verification, header envelope, rate limiting, and delivery dedupe.
- [x] Add `http` polling with baseline, change, down/up, and backoff.
- [x] Add `command` polling and follow with owner-only enforcement, timeout, and output caps.
- [x] Add `stream` with SSE, WebSocket, reconnect, and `Last-Event-ID`.
- [x] Rewrite `DaemonTriggerRuntime` as the supervisor with `state_json`, `when_json`, `last_event_at`, and dedupe.
- [x] Add `ARGOS_PUBLIC_URL` / `--public-url` and pass the trigger data directory.
- [x] Rebuild the Triggers settings page with five types, filter JSON, templates, and status.
- [x] Update Argos Mobile trigger types and summaries.
- [x] Add daemon tests for HMAC, filters, dedupe, templates, command follow, SSE, and helpers.
- [x] Write the user guide, including cloudflared, ngrok, Tailscale Funnel, reverse proxy, and smee recipes.
- [ ] Rotate-secret action in the UI (delete/recreate is the current workaround).
- [ ] Optional `feed` adapter (RSS/Atom) if a concrete story appears.
