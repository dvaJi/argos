import { useState } from "react";
import { Text, View } from "nitro-ui-renderer";
import { describeConnection } from "../lib/connection";
import type { ConnectionTone } from "../lib/connection";
import { useServer } from "../lib/server";
import { useConnection, useNow } from "../lib/useConnection";
import { Icon } from "./Icon";
import { Pressable } from "./Pressable";
import { colors, radius, size, space, typography } from "./theme";

export const TONE_COLOR: Record<ConnectionTone, string> = {
  ok: colors.online,
  degraded: colors.attention,
  down: colors.danger,
};

const BANNER_DELAY_MS = 3000;

const TONE_SURFACE: Record<ConnectionTone, string> = {
  ok: colors.surface,
  degraded: colors.attentionSurface,
  down: colors.dangerSurface,
};

/**
 * Shown under a screen header while the connection isn't fully up: what is wrong, when the
 * next retry runs, and a Retry button. Tapping the text opens the connection details.
 * Renders nothing while connected.
 */
export function ConnectionBanner({ onOpenDetails }: { onOpenDetails: () => void }) {
  const { client } = useServer();
  const info = useConnection(client);
  const [mountedAt] = useState(() => Date.now());
  const now = useNow(info.status !== "online");
  // Quick reconnects (heartbeat replacements, a network switch) come and go without a banner;
  // showing one for each would shift the whole screen.
  const downSince = info.lastOnlineAt ?? mountedAt;
  if (info.status === "online" || (info.status !== "revoked" && now - downSince < BANNER_DELAY_MS)) {
    return null;
  }
  const summary = describeConnection(info, now);
  const canRetry = info.status === "offline";
  return (
    <View
      layout={{
        marginHorizontal: space.lg,
        marginBottom: space.sm,
        paddingLeft: space.md,
        paddingRight: space.sm,
        paddingVertical: space.sm,
        flexDirection: "row",
        alignItems: "center",
        gap: space.sm,
        borderWidth: 1,
      }}
      style={{ cornerRadius: radius.md, background: TONE_SURFACE[summary.tone], borderColor: colors.border }}
    >
      <Pressable onPress={onOpenDetails} layout={{ flex: 1, gap: 2 }}>
        <View layout={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
          <View
            layout={{ width: size.statusDot, height: size.statusDot }}
            style={{ cornerRadius: radius.pill, background: TONE_COLOR[summary.tone] }}
          />
          <Text {...typography.subhead} fontWeight="semibold" color={colors.text} numberOfLines={1}>
            {summary.label}
          </Text>
        </View>
        <Text {...typography.footnote} color={colors.textMuted} numberOfLines={2}>
          {summary.detail}
        </Text>
      </Pressable>
      {canRetry ? (
        <Pressable
          onPress={() => client.reconnectNow()}
          layout={{
            height: size.iconButton,
            paddingHorizontal: space.md,
            flexDirection: "row",
            alignItems: "center",
            gap: space.xs,
            borderWidth: 1,
            flexShrink: 0,
          }}
          style={{ cornerRadius: radius.pill, background: colors.surface, borderColor: colors.border }}
        >
          <Icon name="refresh" size={size.icon.sm} color={colors.text} />
          <Text {...typography.subhead} fontWeight="semibold" color={colors.text}>
            Retry
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}
