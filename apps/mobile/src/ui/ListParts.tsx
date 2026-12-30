import type { ReactNode } from "react";
import { Image, Text, View } from "nitro-ui-renderer";
import mark from "../assets/mark.png";
import { Icon } from "./Icon";
import type { IconName } from "./Icon";
import { Pulse } from "./Pulse";
import { colors, radius, size, space, tileTones, typography } from "./theme";

/** The Argos mark. */
export function Mark({ width }: { width: number }) {
  return <Image image={mark} resizeMode="contain" layout={{ width, height: width }} />;
}

/** Always the same tone for the same name. */
function toneFor(name: string) {
  let hash = 0;
  for (const char of name.toLowerCase()) {
    hash = (hash * 31 + (char.codePointAt(0) ?? 0)) % 9973;
  }
  return tileTones[hash % tileTones.length];
}

/**
 * The rounded square that leads a list row: the project's initial in its own color, or an icon
 * when there is no project. A status dot can sit in its corner.
 */
export function RowTile({ icon, project = "", dot = null }: { icon: IconName; project?: string; dot?: string | null }) {
  const initial = [...project.trim()][0]?.toUpperCase();
  const tone = initial ? toneFor(project) : null;
  return (
    <View layout={{ width: size.tile, height: size.tile, flexShrink: 0 }}>
      <View
        layout={{ flex: 1, alignItems: "center", justifyContent: "center" }}
        style={{ cornerRadius: radius.md, background: tone?.surface ?? colors.surfaceRaised }}
      >
        {tone ? (
          <Text {...typography.headline} color={tone.text}>
            {initial}
          </Text>
        ) : (
          <Icon name={icon} size={size.icon.md} color={colors.textMuted} />
        )}
      </View>
      {dot ? (
        <View
          layout={{ position: "absolute", right: -3, bottom: -3, padding: 3 }}
          style={{ cornerRadius: radius.pill, background: colors.background }}
        >
          <View layout={{ width: 9, height: 9 }} style={{ cornerRadius: radius.pill, background: dot }} />
        </View>
      ) : null}
    </View>
  );
}

export function SectionTitle({ title }: { title: string }) {
  return (
    <Text
      {...typography.footnote}
      fontWeight="semibold"
      color={colors.textFaint}
      layout={{ paddingHorizontal: space.lg, paddingTop: space.lg, paddingBottom: space.xs }}
    >
      {title}
    </Text>
  );
}

/** Row outlines while a list loads for the first time. */
export function LoadingRows({ rows = 7 }: { rows?: number }) {
  return (
    <Pulse layout={{ flex: 1, paddingTop: space.lg }}>
      {Array.from({ length: rows }, (_, index) => (
        <View
          key={index}
          layout={{
            flexDirection: "row",
            alignItems: "center",
            gap: space.md,
            paddingHorizontal: space.lg,
            paddingVertical: space.md,
          }}
        >
          <View
            layout={{ width: size.tile, height: size.tile }}
            style={{ cornerRadius: radius.md, background: colors.surfaceRaised }}
          />
          <View layout={{ flex: 1, gap: space.sm }}>
            <Bar width={LOADING_WIDTHS[index % LOADING_WIDTHS.length]} />
            <Bar width="38%" />
          </View>
        </View>
      ))}
    </Pulse>
  );
}

const LOADING_WIDTHS = ["72%", "54%", "64%", "46%"] as const;

function Bar({ width }: { width: `${number}%` }) {
  return (
    <View layout={{ width, height: 12 }} style={{ cornerRadius: radius.pill, background: colors.surfaceRaised }} />
  );
}

/** What a screen shows when there is nothing to list: a picture, what's missing, and what to do about it. */
export function EmptyState({
  picture,
  title,
  text,
  action,
}: {
  picture: ReactNode;
  title: string;
  text: string;
  action?: ReactNode;
}) {
  return (
    <View layout={{ flex: 1, justifyContent: "center", alignItems: "center", padding: space.xl, gap: space.md }}>
      {picture}
      <Text
        {...typography.title}
        color={colors.text}
        textAlign="center"
        layout={{ alignSelf: "stretch", marginTop: space.sm }}
      >
        {title}
      </Text>
      <Text {...typography.callout} color={colors.textMuted} textAlign="center" layout={{ alignSelf: "stretch" }}>
        {text}
      </Text>
      {action}
    </View>
  );
}
