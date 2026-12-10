# Implementation

Audit registry versions and upstream changes. Update Bun catalogs and workspace manifests together. Verify mobile patches against their new versions before migrating. Check formatting, lint, Knip, type checks, tests and builds.

Cloudflare Vite 2 requires native Cloudflare configuration. Translate the existing domain, entrypoint, compatibility flags, variables and secret bindings. Verify the build and deployment dry run.

Keep QuickJS WASM at the exact version pinned by Pi Codemode. The daemon embeds the WASM consumed by Pi's JavaScript bindings, so resolving the versions independently may break the ABI.
