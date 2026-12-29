# Plan: NitroUI 0.8.0

1. Bump versions in `package.json` and `Modules/*/package.json`, then install.
2. Rebase the navigation patch on 0.8.0 and gate its transitions on upstream's `animateExit`.
3. Run `nitro-ui upgrade --json`: no pending migrations.
4. On Windows, build `:runtime` with CMake 4.1.2 (`android/build.gradle.kts`). 0.8.0 generates
   a C++ file whose object path passes 260 characters, which the ninja in CMake 3.22.1 can't
   open. macOS and Linux keep the SDK's CMake version.
5. Validate: the typecheck, `bun test`, and an Android build.
