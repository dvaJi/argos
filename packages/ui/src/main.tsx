import "./assets/main.css";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { LazyMotion, MotionConfig, domMax } from "motion/react";
import { router } from "./router";
import "katex/dist/katex.min.css";
import { preloadIcons } from "./lib/iconLoader";

declare global {
  interface Window {
    __argosRuntimeKind?: string;
  }
}

window.__argosRuntimeKind ??= "electron";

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
    {/* Honors the OS "reduce motion" setting for every motion component. */}
    <MotionConfig reducedMotion="user">
      <LazyMotion features={domMax} strict>
        <RouterProvider router={router} />
      </LazyMotion>
    </MotionConfig>
  </QueryClientProvider>,
);

setTimeout(() => {
  preloadIcons().catch((error) => {
    console.error("Failed to preload icons:", error);
  });
}, 0);
