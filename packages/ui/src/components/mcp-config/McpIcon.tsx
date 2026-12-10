import { useState } from "react";
import { Icon } from "@iconify/react";
import { useSelector } from "@tanstack/react-store";
import type { McpIconSet } from "@argos/shared/presenter";
import { cn } from "#shadcn/lib/utils";
import { mcpStore } from "#/stores/mcp";
import { themeStore } from "#/stores/theme";
import { pickMcpIcon } from "#/lib/mcpIcon";

interface McpIconProps {
  /** Icon resolved from the server's spec `icons`. */
  icon?: McpIconSet;
  /** The user-configured emoji (or "plugin") used when the server has no icon. */
  fallback?: string;
  className?: string;
}

/** An MCP server/tool/prompt icon: the server's own image, else the configured emoji. */
export function McpIcon({ icon, fallback, className }: McpIconProps) {
  const isDark = useSelector(themeStore, (s) => s.isDark);
  const src = pickMcpIcon(icon, isDark);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  if (src && failedSrc !== src) {
    return (
      <img
        src={src}
        alt=""
        aria-hidden
        draggable={false}
        referrerPolicy="no-referrer"
        className={cn("size-4 shrink-0 rounded-sm object-contain", className)}
        onError={() => setFailedSrc(src)}
      />
    );
  }
  if (fallback === "plugin") {
    return <Icon icon="lucide:puzzle" className={cn("size-3.5 shrink-0 text-muted-foreground", className)} />;
  }
  if (fallback) {
    return (
      <span aria-hidden className={cn("shrink-0 leading-none", className)}>
        {fallback}
      </span>
    );
  }
  return null;
}

/** The icon for a configured server, looked up from the running clients. */
export function McpServerIcon({
  serverName,
  fallback,
  className,
}: {
  serverName: string;
  fallback?: string;
  className?: string;
}) {
  const icon = useSelector(mcpStore, (s) => s.clients.find((client) => client.name === serverName)?.serverInfo?.icon);
  return <McpIcon icon={icon} fallback={fallback} className={className} />;
}
