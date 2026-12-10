import "../src/storybook/browserRuntime";
import "../src/assets/main.css";
import type { Decorator, Preview } from "@storybook/react-vite";
import { LazyMotion, MotionConfig, domMax } from "motion/react";
import { ensureIconsLoaded } from "../src/lib/iconLoader";
import { installMockBridge, setMockRoutes } from "../src/storybook/mockBridge";
import type { MockRouteHandlers } from "../src/storybook/mockBridge";

installMockBridge();

const withThemeAndMocks: Decorator = (Story, context) => {
  const isDark = context.globals.theme !== "light";
  document.documentElement.classList.toggle("dark", isDark);
  setMockRoutes((context.parameters.argos as { routes?: MockRouteHandlers } | undefined)?.routes);
  return (
    <MotionConfig reducedMotion="user">
      <LazyMotion features={domMax} strict>
        <div className="min-h-screen bg-background p-6 text-foreground">
          <Story />
        </div>
      </LazyMotion>
    </MotionConfig>
  );
};

const preview: Preview = {
  decorators: [withThemeAndMocks],
  // The app bundles its Iconify collections offline and registers them at
  // startup; do the same before any story renders so icons never pop in.
  loaders: [
    async () => {
      await ensureIconsLoaded();
      return {};
    },
  ],
  globalTypes: {
    theme: {
      description: "Color theme",
      toolbar: {
        title: "Theme",
        icon: "mirror",
        items: [
          { value: "dark", title: "Dark" },
          { value: "light", title: "Light" },
        ],
        dynamicTitle: true,
      },
    },
  },
  initialGlobals: { theme: "dark" },
  parameters: {
    layout: "fullscreen",
    controls: { expanded: true },
  },
};

export default preview;
