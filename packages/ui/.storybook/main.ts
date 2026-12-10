import type { StorybookConfig } from "@storybook/react-vite";
import type { PluginOption } from "vite";

const isTanstackRouterPlugin = (plugin: PluginOption): boolean =>
  Boolean(plugin && typeof plugin === "object" && "name" in plugin && String(plugin.name).includes("tanstack-router"));

/**
 * Storybook reuses `packages/ui/vite.config.ts` (path aliases, Tailwind,
 * React Compiler) so stories render exactly like the app. Two app-only bits
 * are stripped: the TanStack Router codegen plugin (stories never route) and
 * the multi-page HTML build inputs (Storybook owns its own entry).
 */
const config: StorybookConfig = {
  stories: ["../src/**/*.stories.tsx"],
  framework: { name: "@storybook/react-vite", options: {} },
  core: { disableTelemetry: true },
  viteFinal: (viteConfig) => {
    viteConfig.plugins = (viteConfig.plugins ?? []).flat().filter((plugin) => !isTanstackRouterPlugin(plugin));
    if (viteConfig.build?.rolldownOptions) {
      delete viteConfig.build.rolldownOptions.input;
    }
    if (viteConfig.build) {
      delete viteConfig.build.outDir;
    }
    viteConfig.server = { ...viteConfig.server, proxy: undefined, port: undefined, strictPort: false };
    return viteConfig;
  },
};

export default config;
