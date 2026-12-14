# Turbo Remote Cache

Argos builds share Turborepo task results (typecheck, build, test, lint) through a
self-hosted remote cache instead of only local `.turbo` folders and GitHub caches.
This is why a fresh PR check finishes in ~1.5 minutes: `prcheck.yml` restores every
uncached-by-PR result from the shared cache.

## Infrastructure

| Piece | Where | Notes |
| --- | --- | --- |
| Cache server | Coolify → **Infra** project → **TurboCache** service (`ghcr.io/brunojppb/turbo-cache-server:latest`) | Implements the Turborepo remote cache HTTP API |
| Storage | Cloudflare R2 bucket `aipurrjects-turbo-cache` | Artifacts stored as `<team>/<hash>` objects (team is `argos`) |
| Public URL | `https://turbocache-l13jtgory2psszioq02rfnbl.aipurrjects.xyz` | Cloudflare-proxied; routed to the container by the Coolify proxy |

Port gotcha: the Coolify UI shows the domain as `…:8000` (the container port), but
Cloudflare does not proxy port 8000, so clients must use the bare domain above —
it resolves to 443 and the proxy routes by hostname. `curl`-ing the `:8000` URL
times out; that is expected, not an outage.

Auth is a single bearer token: the Coolify env var `TURBO_TOKEN`
(`= ${SERVICE_PASSWORD_64_TURBOCACHE}` on the TurboCache service). The server rejects
unauthenticated calls with `401 Unauthorized. Invalid TURBO_TOKEN`.

## CI wiring

The repo settings on GitHub hold two secrets and one variable; every workflow that
runs turbo (`prcheck.yml`, `build.yml`, `release.yml`, `windows-arm64-e2e.yml`) sets
them as workflow env:

```yaml
env:
  TURBO_API: ${{ secrets.TURBO_API }}   # https://turbocache-l13jtgory2psszioq02rfnbl.aipurrjects.xyz
  TURBO_TEAM: ${{ vars.TURBO_TEAM }}    # argos
  TURBO_TOKEN: ${{ secrets.TURBO_TOKEN }}
```

`turbo.json` enables the feature with `"remoteCache": { "enabled": true }`.

Unlike the GitHub caches (which `setup-build` writes only from `master`), every run
with the secrets — including PR runs from branches of this repo — reads **and
writes** the remote cache. Fork PRs do not receive secrets, so they simply run
without the remote cache.

## Local development

By default turbo only uses your local `.turbo` cache. To share results with CI, set
the same variables locally (get the token from Coolify → Infra → TurboCache →
Environment → `SERVICE_PASSWORD_64_TURBOCACHE`):

PowerShell:

```powershell
$env:TURBO_API = "https://turbocache-l13jtgory2psszioq02rfnbl.aipurrjects.xyz"
$env:TURBO_TEAM = "argos"
$env:TURBO_TOKEN = "<token from Coolify>"
bun x turbo run typecheck build
```

bash/zsh:

```bash
export TURBO_API="https://turbocache-l13jtgory2psszioq02rfnbl.aipurrjects.xyz"
export TURBO_TEAM="argos"
export TURBO_TOKEN="<token from Coolify>"
```

turbo does not read `.env` files itself, so the variables must be present in the
shell (direnv or a shell profile work well).

## Verify

```bash
curl -sS -H "Authorization: Bearer $TURBO_TOKEN" \
  "$TURBO_API/v8/artifacts/status?slug=$TURBO_TEAM"
# {"status":"enabled"}
```

Without the header the same endpoint returns `401` — useful to tell "server down"
from "bad token".

## Troubleshooting

- **`401 Unauthorized. Invalid TURBO_TOKEN`** — the token differs from Coolify's
  current `SERVICE_PASSWORD_64_TURBOCACHE`. Update the GitHub secret `TURBO_TOKEN`
  (`gh secret set TURBO_TOKEN -R dvaJi/argos`) and your local env.
- **Connection timeout on `:8000`** — you used the Coolify display URL; drop the
  port (see above).
- **Everything misses the cache** — check the service is running in Coolify
  (status shows `running:…`) and that R2 still holds `argos/*` objects.
- **CI ignores the cache entirely** — the four env vars must be in workflow scope
  for the step that invokes turbo; check the step's `env:` dump in the run log for
  `TURBO_API: ***`.
