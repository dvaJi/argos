import "#/assets/main.css";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createRootRoute,
  createRoute,
  createRouter,
  createHashHistory,
  redirect,
  RouterProvider,
} from "@tanstack/react-router";
import type { ErrorComponentProps } from "@tanstack/react-router";
import { getSettingsRouteItems } from "@argos/shared/settingsNavigation";
import { preloadIcons } from "../src/lib/iconLoader";
import { getRuntimePlatform } from "#api/runtime";
import SettingsApp from "./App";

import SettingsOverview from "./components/SettingsOverview";
import CommonSettings from "./components/CommonSettings";
import DisplaySettings from "./components/DisplaySettings";
import ProjectsSettings from "./components/ProjectsSettings";
import EnvironmentsSettings from "./components/EnvironmentsSettings";
import ModelProviderSettings from "./components/ModelProviderSettings";
import McpSettings from "./components/McpSettings";
import ArgosAgentsSettings from "./components/ArgosAgentsSettings";
import AcpSettings from "./components/AcpSettings";
import ToolchainsSettings from "./components/ToolchainsSettings";
import RemoteSettings from "./components/RemoteSettings";
import ServerSettings from "./components/ServerSettings";
import NotificationsHooksSettings from "./components/NotificationsHooksSettings";
import ScheduledTasksSettings from "./components/ScheduledTasksSettings";
import TriggersSettings from "./components/TriggersSettings";
import PluginsSettings from "./components/PluginsSettings";
import SkillsSettings from "./components/skills/SkillsSettings";
import PromptSetting from "./components/PromptSetting";
import KnowledgeBaseSettings from "./components/KnowledgeBaseSettings";
import DataSettings from "./components/DataSettings";
import ShortcutSettings from "./components/ShortcutSettings";
import AboutUsSettings from "./components/AboutUsSettings";
import DaemonConnectionBanner from "../src/components/DaemonConnectionBanner";

const settingsRouteItems = getSettingsRouteItems(getRuntimePlatform());

function RootErrorComponent({ error }: ErrorComponentProps) {
  const message = error instanceof Error ? error.message : String(error);
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-6 text-foreground">
      <div className="max-w-lg space-y-2 rounded-lg border border-border bg-card p-6 shadow-sm">
        <div className="text-sm font-semibold">Settings error</div>
        <p className="text-sm text-muted-foreground">{message}</p>
      </div>
    </div>
  );
}

const rootRoute = createRootRoute({
  component: SettingsApp,
  errorComponent: RootErrorComponent,
});

import type { RouteComponent } from "@tanstack/react-router";

const componentMap: Record<string, RouteComponent> = {
  "settings-overview": SettingsOverview,
  "settings-common": CommonSettings,
  "settings-display": DisplaySettings,
  "settings-environments": EnvironmentsSettings,
  "settings-projects": ProjectsSettings,
  "settings-provider": ModelProviderSettings,
  "settings-mcp": McpSettings,
  "settings-argos-agents": ArgosAgentsSettings,
  "settings-acp": AcpSettings,
  "settings-toolchains": ToolchainsSettings,
  "settings-remote": RemoteSettings,
  "settings-server": ServerSettings,
  "settings-notifications-hooks": NotificationsHooksSettings,
  "settings-scheduled-tasks": ScheduledTasksSettings,
  "settings-triggers": TriggersSettings,
  "settings-plugins": PluginsSettings,
  "settings-skills": SkillsSettings,
  "settings-prompt": PromptSetting,
  "settings-knowledge-base": KnowledgeBaseSettings,
  "settings-database": DataSettings,
  "settings-shortcut": ShortcutSettings,
  "settings-about": AboutUsSettings,
};

const settingsRoutes = settingsRouteItems
  // `.flatMap` here widens the route union and breaks TanStack Router's strict
  // route typing — the `.map().filter(Boolean)` shape is load-bearing.
  .map((item) => {
    if (item.routeName === "settings-dashboard") {
      return createRoute({
        getParentRoute: () => rootRoute,
        path: item.path,
        beforeLoad: () => {
          throw redirect({ to: "/overview" as any });
        },
      });
    }

    const Comp = componentMap[item.routeName as string];
    if (!Comp) {
      return null;
    }

    if (item.path.includes(":providerId?")) {
      const providerRoute = createRoute({
        getParentRoute: () => rootRoute,
        path: "/provider",
        component: Comp,
      });

      const providerDetailRoute = createRoute({
        getParentRoute: () => providerRoute,
        path: "$providerId",
        component: Comp,
      });

      return providerRoute.addChildren([providerDetailRoute]);
    }

    return createRoute({
      getParentRoute: () => rootRoute,
      path: item.path,
      component: Comp,
    });
  })
  .filter(Boolean);

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  beforeLoad: () => {
    throw redirect({ to: "/overview" as any });
  },
});

const routeTree = rootRoute.addChildren([indexRoute, ...settingsRoutes] as any);

const settingsRouter = createRouter({
  routeTree,
  history: createHashHistory(),
});

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      gcTime: 300_000,
    },
  },
});

const root = createRoot(document.getElementById("app")!);
root.render(
  <QueryClientProvider client={queryClient}>
    <RouterProvider router={settingsRouter} />
    <DaemonConnectionBanner placement="overlay" />
  </QueryClientProvider>,
);

setTimeout(() => {
  preloadIcons().catch((error) => {
    console.error("Failed to preload icons:", error);
  });
}, 0);
