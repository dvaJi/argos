/**
 * Worker entry for pi's codemode sandbox in the compiled `argos-pi-worker`.
 *
 * Inside a Bun-compiled executable pi resolves the codemode worker as
 * `./src/extensions/codemode/worker.ts` relative to the build root (see
 * `getCodemodeWorkerSpecifier()` in pi's config), because pi-codemode's own
 * worker file is not on disk there. `build.mjs` passes this file as an extra
 * entrypoint, as pi's own binary build does.
 */
import "@earendil-works/pi-codemode/worker";
