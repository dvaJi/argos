# Trigger sources — plan

## Architecture

`DaemonTriggerRuntime` stays the supervisor: it owns the table, secrets, status, dedupe, filters, prompt rendering,
and session creation. Each type is a small adapter behind a shared contract.

```text
apps/daemon/src/host/triggers/
  types.ts       TriggerSource, TriggerSourceContext, TriggerStateStore, TriggerTypeDefinition
  registry.ts    built-in registry and config validation
  util.ts        durations, dotted paths, when operators, templates, env refs, line diff, argv, env
  webhook.ts     bearer + HMAC, header allowlist, rate limit, dedupe key
  folder.ts      chokidar watcher with burst coalescing
  http.ts        poll loop, baseline/change, down/up, backoff
  command.ts     argv spawn, timeout, poll/follow, output caps
  stream.ts      SSE parser + WebSocket, reconnect, Last-Event-ID
```

The runtime starts one instance per enabled trigger (lazy for webhooks: `handleWebhook` starts it on demand) and
stops it on disable, update, or removal. A failed start is recorded in `last_error`.

## Data

`argos_triggers` gains `when_json`, `last_event_at`, and `state_json`. Existing databases are migrated with
`ALTER TABLE` when a column is missing. `state_json` holds poll baselines, SSE ids, and the recent dedupe map; it
resets when the normalized config changes.

## Contracts and UI

- `packages/shared/src/triggers.ts`: five types, permissive config, type catalog, `when`, `lastEventAt`.
- `packages/shared-contracts/src/routes/triggers.routes.ts`: extended config schema, per-type required fields,
  and the command-owner rule.
- `TriggersSettings.tsx`: one page with type filter chips, a type picker, per-type fields, filter JSON, prompt
  template help, webhook URL/secret copy, and status.
- `apps/mobile/src/lib/automations.ts`: type union and summaries updated for read-only mobile listings.

## Public URL

`ARGOS_PUBLIC_URL` / `--public-url` is passed into `startDaemon` and used by `setOrigin`; the daemon falls back to
the bound origin. This only changes the advertised webhook URL; exposure is the operator's tunnel or proxy.

## Verification

- `bun check` in `apps/daemon` and `packages/ui`.
- `bun test test/triggerRuntime.test.ts test/triggerUtil.test.ts` (HMAC, filter, dedupe, template, folder,
  command follow, SSE).
- Manual: create each type, copy the webhook URL, send a signed delivery, check `lastRunAt` / `lastError`.
- `bun run format`, `bun run lint`.
