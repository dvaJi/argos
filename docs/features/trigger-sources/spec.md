# Trigger sources

## User need

Argos only started agents from a webhook or a folder. Developers wanted the same "start work when something
happens" for GitHub issues, CI results, deployments, logs, and hosted relays, without adding a full event platform.

## Goal

Turn the trigger runtime into a small source registry with a curated, coding-native set of types:

- **webhook** (hardened: GitHub HMAC, header envelope, filters, templates, dedupe)
- **folder** (unchanged)
- **http** poll (JSON path, regex, change detection, down/up)
- **command** poll (owner-only, polling or follow)
- **stream** (SSE/WebSocket, including smee.io so a tunnel is optional)

## Behaviour

- Every trigger keeps the existing shape: a prompt runs in a new session or a bound session, with `outside`
  (read-only tools) or `owner` (full tools) trust.
- A trigger may carry a `when` filter and a `{{path}}` prompt template. Unmatched events start no session.
- Webhook auth accepts `Authorization: Bearer <secret>` and GitHub's `X-Hub-Signature-256` / `X-Signature` HMAC.
- Webhook events are `{ body, headers }`; headers are limited to content type, user agent, `x-github-event`,
  `x-github-delivery`, `x-event-type`, and `x-request-id`.
- Events carrying an idempotency key (for example `X-GitHub-Delivery`) are deduped for 10 minutes.
- Polling types use a first-run baseline, change detection, backoff up to 15 minutes, a 1 MB HTTP cap, and a
  200 KB command-output cap. Shell commands run as owner only, with a minimal environment, a timeout, and argv
  splitting (no shell pipes).
- `ARGOS_PUBLIC_URL` / `--public-url` makes Settings advertise the tunnel or reverse-proxy origin in webhook URLs.
- The daemon keeps source state (baselines, cursors, dedupe) in `state_json`; config changes reset it.

## Security

- The hook route bypasses pairing auth by design; the trigger secret is the only gate. Documentation must say so.
- `owner` trust plus a public webhook is effectively remote code execution if the secret leaks. Prefer `outside`
  trust or HMAC plus filters.
- Command sources are owner-only at validation and at start time.
- Secrets in HTTP/stream config may use `${ENV_NAME}`; raw secrets in headers are visible in the config.

## Out of scope

- Home-automation adapters (MQTT, Modbus, serial, ONVIF, FTP, SMTP, syslog, presence, system, calendar).
- Chat transports (Slack, Telegram, Discord, mail) until a reply-channel story requires them.
- Pine's topics, routes, shared state, and event-log UI. Triggers stay one page and one mental model.
- A built-in tunnel. Exposure stays "bring your own tunnel/reverse proxy", with smee as the outbound option.
