import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "argos-landing",
    compatibilityDate: "2026-06-24",
    compatibilityFlags: ["nodejs_compat"],
    entrypoint: "./src/server-entry.ts",
    observability: { enabled: true },
    domains: ["argos.aipurrjects.xyz"],
    env: {
      GITHUB_CLIENT_ID: bindings.text("Ov23liMtwvVfnG8THa5a"),
      OAUTH_DEEPLINK_SCHEME: bindings.text("argos"),
      GITHUB_CLIENT_SECRET: bindings.secret(),
      ERRORDX_DSN: bindings.secret(),
    },
  },
});
