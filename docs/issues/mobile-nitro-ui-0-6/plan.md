# Plan: NitroUI 0.6.1

1. Bump versions in `package.json` and `Modules/*/package.json`, then install.
2. Run `nitro-ui upgrade --json`: no pending migrations.
3. Recreate both patches against 0.6.1 with `bun patch`.
4. Apply the API changes from the release notes:
   - the `Linking` import moves to `nitro-links`;
   - lists use the `ListDataSource` constructor;
   - drop the glass entry from `app.json` modules.
5. Validate: `nitro-ui prepare`, the typecheck, `bun test`, and an Android build.
