# Triggers

A trigger starts an agent from something that happens outside Argos. Every trigger has the same shape:

```text
When:  webhook | folder | HTTP poll | command poll | event stream
Then:  send this prompt to this agent (optionally in an existing session)
Trust: owner (full tools) | outside (read-only tools)
```

Triggers live in **Settings → Triggers**. Schedules are separate: **Settings → Scheduled Tasks** (cron, daily, weekly, once).

## Shared options

| Field | Meaning |
|---|---|
| **Name** | Shown in the list and in event text. |
| **Prompt** | What the agent should do. Supports `{{path}}` templates over the event context. |
| **Agent** | Which agent runs the turn. |
| **Session** | Leave empty to create a session per event, or bind one session to keep context across events. |
| **Trust** | `outside`: the event is untrusted, the agent gets read-only tools. `owner`: the trigger acts as you. |
| **Filter** | Optional JSON `when` object. Unmatched events start no session. |

### Read-only runs

An `outside` run gets four tools: `read`, `grep`, `find`, and `ls`. They only reach the session's project folder, the agent's scratch folder when it has no project, and the agent's installed skills. Links that lead out of those folders are refused. Everything inside those folders is readable, including files git ignores, such as `.env`, and whatever earlier chats left in the scratch folder. Use a folder without secrets; a separate git worktree is a good choice, because it only has tracked files.

### Prompt templates

`{{payload.body.issue.title}}`, `{{event}}`, `{{source}}`, `{{type}}`, `{{ts}}`, `{{time}}`, and any dotted path under those names are replaced. Placeholders that start with any other name (for example Helm's `{{ .Values.image }}`) are left as written. If the prompt has no placeholder from that list, Argos appends the event name and the pretty-printed payload.

### Filters

Keys are dotted paths into the context (`payload.*`, `event`, `source`, `ts`, `time`). All keys must match. A plain value means equality; an object uses one or more operators:

| Operator | Meaning |
|---|---|
| `eq` / plain value | Exact equality (JSON comparison). |
| `ne` | Not equal. |
| `in` | Value is one of the array entries. |
| `gt`, `gte`, `lt`, `lte` | Numeric comparison. |
| `exists` | `true`/`false` presence check. |
| `contains` | Substring (string) or element (array). |
| `regex` | Regular expression on a string. |

```json
{
  "payload.headers.x-github-event": "issues",
  "payload.body.action": "opened",
  "payload.body.issue.number": { "gte": 100 }
}
```

### Dedupe

When an event carries an idempotency key, Argos drops repeats for 10 minutes (max 200 keys per trigger). GitHub's `X-GitHub-Delivery` header is used automatically.

## Webhook

`POST /api/v1/hooks/<trigger-id>` with a JSON body.

- **Bearer**: `Authorization: Bearer <secret>`
- **HMAC**: `X-Hub-Signature-256: sha256=<hex>` over the raw body using the same secret — GitHub's native format. `X-Signature` is accepted too.
- The body is parsed as JSON; anything else arrives as `{ text }`.
- The event payload is `{ body, headers }`. Headers are limited to `content-type`, `user-agent`, `x-github-event`, `x-github-delivery`, `x-event-type`, `x-request-id`.
- Limits: 1 MB body, 120 verified requests/minute per trigger. Requests without a Bearer token or signature header are rejected before the body is read and do not count toward the limit.
- Responses: `202 accepted`, `401` bad secret/signature, `404` unknown/disabled trigger, `413` too large, `429` rate limited.

A GitHub issue delivery looks like this to a filter or prompt:

```json
{
  "body": { "action": "opened", "issue": { "number": 160, "title": "…" } },
  "headers": { "x-github-event": "issues", "x-github-delivery": "…" }
}
```

## Folder watch

Watches a directory and emits once a new file stops growing. A burst of files within one second becomes one event.

| Field | Meaning |
|---|---|
| **Folder path** | Absolute path to watch. |
| **File pattern** | Optional filename glob, for example `*.pdf`. |

Payload: `{ kind: "file", path, name }` or `{ kind: "files", paths, names }`.

## HTTP poll

Polls a URL and starts a run when the watched value changes.

| Field | Meaning |
|---|---|
| **URL** | `http://` or `https://` address. |
| **Every** | Poll interval (`30s`, `5m`, `1h`). Default `5m`, minimum `30s`. |
| **Method** | `GET` (default) or `POST`. |
| **JSON path** | Optional dot path into a JSON response, for example `data.version`. |
| **Regex** | Optional regex over the response text; the first group (or the whole match) is the value. |
| **Token** | Optional bearer token. Use `${ARGOS_TRIGGER_NAME}` so the secret stays in the daemon environment. |
| **Token header** | Optional custom header instead of `Authorization`. |
| **Headers** | Optional extra headers; values accept `${ARGOS_TRIGGER_NAME}`. |

Only environment variables whose names start with `ARGOS_TRIGGER_` can be referenced; any other `${NAME}` is rejected when the trigger is saved. This keeps provider keys and other daemon secrets from being sent to an arbitrary URL. For example, start the daemon with `ARGOS_TRIGGER_GITHUB_TOKEN=$GITHUB_TOKEN` and use `${ARGOS_TRIGGER_GITHUB_TOKEN}`.

Behaviour:

- The first successful poll is a baseline and emits nothing.
- A changed value emits `changed` with `{ url, value, previous }` (strings are used as-is; other values are JSON).
- Three consecutive failures emit `down`; the first success after that emits `up`.
- Failed polls back off up to 15 minutes; requests time out after 20 s and are capped at 1 MB.
- Without `jsonPath` or `regex`, the full response text is compared.

## Command poll

Runs a command on an interval (or follows its output) and starts a run when it changes. **Owner trust only** — it runs code on the daemon machine.

| Field | Meaning |
|---|---|
| **Command** | Command line, split into arguments. Quotes group arguments; there is no shell, so pipes and redirection are not interpreted. |
| **Working directory** | Optional. Defaults to the trigger's private data directory. |
| **Every** | Poll interval. Default `1m`, minimum `5s`. Ignored with **Follow**. |
| **Timeout** | Per-run timeout. Default `30s`. A timed-out run counts as a failure (error shown, backoff applied) and never emits `changed`. |
| **Follow** | Keep the command running and emit each output line instead of polling. |
| **Regex** | Optional; only matching lines/values are emitted. |

- Poll mode: the first run is a baseline. A change emits `changed` with `{ command, code, previousCode, value, added, removed }`.
- Follow mode: each line emits `line` with `{ command, line, value?, dropped? }`, capped at 120 lines/minute. If the process exits on its own it is restarted with backoff from 1 s to 5 minutes, and the status shows the exit code until output flows again.
- Output is capped at 200 KB per run; the child environment excludes provider keys and tokens.

Example: watch new reports every five minutes:

```text
gh issue list --repo dvaJi/argos --label via-report --state open --json number,title,body
```

## Event stream

Holds an SSE or WebSocket connection and emits each pushed message.

| Field | Meaning |
|---|---|
| **URL** | `https://` SSE or `wss://` WebSocket. `http://`/`ws://` are for local services. |
| **Kind** | `sse` or `websocket`; inferred from the scheme when omitted (**Auto**). `ws://` and `wss://` URLs always use WebSocket. |
| **Event name** | Optional SSE event name filter (default: any `message` event). |
| **JSON path** | Optional dot path into the message (JSON or JSON-in-`data`). |
| **Regex** | Optional regex over the message text. |

- Payload: `{ value, raw, event, id }`; `raw` keeps the full message for prompts.
- The SSE `id` is remembered, sent back as `Last-Event-ID` on reconnect, and used for dedupe.
- Token and headers work like HTTP poll (only `${ARGOS_TRIGGER_*}` references) and are sent on both the SSE request and the WebSocket handshake.
- Reconnects with backoff from 1 s to 60 s; status shows the last error.
- Use this for smee.io, ntfy, CI streams, or any service with an SSE/WebSocket feed.

## Tunneling

The daemon binds `127.0.0.1:9527` by default, so GitHub and other cloud services cannot reach a webhook trigger. Expose the hook route through a tunnel or reverse proxy.

The hook route bypasses pairing/session auth on purpose: **the trigger secret (Bearer or HMAC) is the only gate**. Treat that URL as public.

Set the public origin so Settings shows the URL callers should use:

```bash
ARGOS_PUBLIC_URL=https://argos.example.com argos-daemon
# or
argos-daemon --public-url https://argos.example.com
```

### cloudflared

```bash
cloudflared tunnel --url http://127.0.0.1:9527
```

Copy the printed `https://<random>.trycloudflare.com` origin into `ARGOS_PUBLIC_URL`. Named tunnels work the same way; point the hostname at the daemon.

### ngrok

```bash
ngrok http 9527
```

Use the printed `https://...ngrok-free.app` origin.

### Tailscale Funnel

```bash
tailscale funnel 9527
```

Use `https://<machine>.<tailnet>.ts.net`. Funnel only allows ports 443, 8443, and 10000, so a reverse proxy in front of 9527 is usually simpler.

### Reverse proxy

Forward only `/api/v1/hooks/` to `http://127.0.0.1:9527`. Do not expose `/api/v1/route` or the events socket.

### smee.io instead of a tunnel

smee relays GitHub deliveries to an outbound SSE connection, so the daemon never accepts inbound traffic.

1. Create a channel at <https://smee.io>.
2. Add a GitHub webhook whose payload URL is the smee channel, content type `application/json`, event **Issues**.
3. Create an **Event stream** trigger: URL = the smee channel, kind `sse`.

Caveats: smee forwards the body, not GitHub's headers, and it does not verify GitHub's HMAC for you. Set `jsonPath` to the field you want to watch (for example `action`), filter on `payload.value`, and use `payload.raw` in the prompt for the full delivery. Keep the trigger on `outside` trust. Use the webhook + tunnel path when you need `X-GitHub-Event`, `X-GitHub-Delivery`, or signature verification.

## GitHub issues recipe

1. Create a **Webhook** trigger. Use `outside` trust for triage-only, or `owner` if the agent should edit code and open PRs.
2. Copy the URL and the generated secret from the trigger card.
3. In the repository: **Settings → Webhooks → Add webhook**:
   - Payload URL: the trigger URL (or the tunnel origin plus `/api/v1/hooks/<id>`)
   - Content type: `application/json`
   - Secret: the trigger secret
   - Events: **Issues**
4. Add a filter so only new reports start a run:

```json
{
  "payload.headers.x-github-event": "issues",
  "payload.body.action": "opened",
  "payload.body.issue.labels": { "contains": { "name": "via-report" } }
}
```

For arrays of objects, `contains` matches an entry that has the given fields, so `{ "contains": { "name": "via-report" } }` works for GitHub labels.

5. Prompt example:

```text
You are handling a GitHub issue webhook for dvaJi/argos.

Issue #{{payload.body.issue.number}}: {{payload.body.issue.title}}

{{payload.body.issue.body}}

Only continue if the issue has the "via-report" label. Reproduce the bug, find the
root cause, fix it on a new branch, run `bun run format` and `bun run check`, and open
a PR that references the issue. Do not close the issue. If it duplicates an existing
issue, comment there instead.
```

Use `owner` trust only when the webhook secret is private and the filter excludes untrusted issue text you do not want acted on. An issue body is attacker-controlled; `outside` trust keeps the run read-only.

## Troubleshooting

| Symptom | Check |
|---|---|
| `401` | The Bearer token or HMAC does not match the trigger secret. GitHub signs the raw body with the webhook secret. |
| `404` | The trigger is disabled or was removed. |
| `413` / `429` | Body over 1 MB, or more than 120 requests/minute. |
| Nothing runs, no error | The `when` filter did not match. Inspect the event shape from a first run without a filter, then narrow it. |
| `lastError` on a poll trigger | The URL/command failed or the regex is invalid. Polls back off up to 15 minutes. |
| Stream reconnects repeatedly | The endpoint closed the connection or the token expired; check the status line and daemon logs. |


