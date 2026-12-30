import { useCallback, useState } from "react";
import type { ReactNode } from "react";
import { useNavigation } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";
import { useServer } from "../../lib/server";
import { count } from "../../lib/settings/shared";
import {
  amount,
  describeLimit,
  formatCost,
  formatTokens,
  formatUsage,
  getLimits,
  getUsage,
  rank,
  toBars,
  totalTokens,
} from "../../lib/settings/usage";
import type {
  LimitProvider,
  LimitView,
  UsageBar,
  UsageMetric,
  UsageStats,
  UsageWindow,
} from "../../lib/settings/usage";
import { useSettings } from "../../lib/settings/useSettings";
import { Pressable } from "../../ui/Pressable";
import { ProviderTile } from "../../ui/ProviderTile";
import { HeaderActions, IconButton, Pill } from "../../ui/ScreenHeader";
import { SettingsForm, SettingsNote, SettingsPage, SettingsSection, SettingsStatus } from "../../ui/SettingsPage";
import { colors, radius, size, space, typography } from "../../ui/theme";
import type { ScreenNavigation } from "../routes";

const WINDOWS: Array<{ value: UsageWindow; label: string }> = [
  { value: "past24h", label: "24 hours" },
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
  { value: "90d", label: "90 days" },
];
const METRICS: Array<{ value: UsageMetric; label: string }> = [
  { value: "cost", label: "Cost" },
  { value: "tokens", label: "Tokens" },
];
const MAX_MODELS = 8;

/** Plan limits first (is there any left?), then what was used, by day, agent and model. */
export function UsageScreen() {
  const navigation = useNavigation<ScreenNavigation<"Usage">>();
  const { client } = useServer();
  const [window, setWindow] = useState<UsageWindow>("30d");
  const [metric, setMetric] = useState<UsageMetric>("cost");
  // Apart, because limits can wait on the plan's provider: neither holds up or hides the other.
  const limits = useSettings(useCallback(() => getLimits(client), [client]));
  const usage = useSettings(useCallback(() => getUsage(client, window), [client, window]));
  // The last window's numbers stay on screen, dimmed, until the new ones arrive.
  const stale = usage.data !== null && usage.data.window !== window;

  return (
    <SettingsPage
      title="Usage"
      onBack={() => navigation.goBack()}
      trailing={
        <HeaderActions>
          <IconButton
            icon="refresh"
            onPress={() => {
              void limits.reload();
              void usage.reload();
            }}
          />
        </HeaderActions>
      }
    >
      <View layout={{ gap: space.md }}>
        {limits.failure || !limits.data ? <SettingsStatus failure={limits.failure} /> : null}
        {limits.data?.providers.map((provider) => (
          <LimitCard key={provider.id} provider={provider} now={limits.data!.readAt} />
        ))}
        {limits.data?.providers.length === 0 ? (
          <SettingsNote text="No plan limits to show. They appear once Claude Code is signed in on the server, or Codex has run there." />
        ) : null}
      </View>

      <View layout={{ gap: space.md }}>
        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: space.sm }}>
          {WINDOWS.map(({ value, label }) => (
            <Pill key={value} label={label} active={value === window} onPress={() => setWindow(value)} />
          ))}
        </View>
        {usage.failure || !usage.data ? <SettingsStatus failure={usage.failure} /> : null}
      </View>

      {usage.data ? (
        <View layout={{ gap: space.xl }} style={{ opacity: stale ? 0.5 : 1 }}>
          <Spending key={`${usage.data.window}-${metric}`} stats={usage.data} metric={metric} onMetric={setMetric} />
        </View>
      ) : null}
    </SettingsPage>
  );
}

const LIMIT_COLOR = { ok: colors.accent, low: colors.attention, out: colors.danger };

function LimitCard({ provider, now }: { provider: LimitProvider; now: number }) {
  return (
    <SettingsSection>
      <Row
        tile={<ProviderTile id={provider.id} name={provider.label} />}
        title={provider.label}
        detail={provider.plan}
      />
      {provider.error || provider.windows.length === 0 ? (
        <SettingsForm>
          <SettingsNote text={provider.error ?? "This plan doesn't report any limits."} />
        </SettingsForm>
      ) : (
        provider.windows.map((window) => <Limit key={window.id} limit={describeLimit(window, now)} />)
      )}
    </SettingsSection>
  );
}

function Limit({ limit }: { limit: LimitView }) {
  return (
    <View layout={{ paddingVertical: space.md, gap: space.sm }}>
      <View layout={{ flexDirection: "row", alignItems: "center", gap: space.md }}>
        <Text {...typography.callout} color={colors.text} numberOfLines={1} layout={{ flex: 1 }}>
          {limit.label}
        </Text>
        <Text {...typography.callout} fontWeight="semibold" color={colors.text} layout={{ flexShrink: 0 }}>
          {limit.left === 0 ? "Used up" : `${limit.left}% left`}
        </Text>
      </View>
      <Meter percent={limit.left} color={LIMIT_COLOR[limit.tone]} />
      <SettingsNote text={limit.detail} />
    </View>
  );
}

function Meter({ percent, color }: { percent: number; color: string }) {
  return (
    <View
      layout={{ height: size.chart.meter, flexDirection: "row" }}
      style={{ cornerRadius: radius.pill, background: colors.surfaceRaised }}
    >
      {percent > 0 ? (
        <View
          layout={{ width: `${percent}%`, minWidth: size.chart.meter, height: size.chart.meter }}
          style={{ cornerRadius: radius.pill, background: color }}
        />
      ) : null}
    </View>
  );
}

function Spending({
  stats,
  metric,
  onMetric,
}: {
  stats: UsageStats;
  metric: UsageMetric;
  onMetric: (metric: UsageMetric) => void;
}) {
  const { summary } = stats;
  const bars = toBars(stats.dailySeries);
  const [picked, setPicked] = useState<string | null>(null);
  const bar = bars.find(({ key }) => key === picked);
  const agents = rank(stats.services, metric);
  const models = rank(stats.modelBreakdown, metric);
  const shown = models.slice(0, MAX_MODELS);
  const top = Math.max(...shown.map((model) => amount(model, metric)), 0);
  const total = metric === "cost" ? formatCost(summary.rawTokenCostUsd) : formatTokens(totalTokens(stats));
  const { unpricedTurns } = summary.costQuality;

  if (summary.messageCount === 0) {
    return <SettingsNote text="Nothing was used in this time." />;
  }
  return (
    <>
      <SettingsSection
        footer={
          metric === "cost"
            ? `What the tokens would cost at API prices, not your bill: a plan like Claude Max or ChatGPT Plus already covers its own.${
                unpricedTurns > 0 ? " Some of it has no known price and isn't counted." : ""
              }`
            : null
        }
      >
        <SettingsForm>
          <View layout={{ flexDirection: "row", alignItems: "center", gap: space.md }}>
            <View layout={{ flex: 1 }}>
              <Text {...typography.largeTitle} color={colors.text} numberOfLines={1}>
                {bar ? formatUsage(bar, metric) : total}
              </Text>
              <Text {...typography.footnote} color={colors.textMuted} numberOfLines={1}>
                {bar ? bar.label : count(summary.activeDays, "active day")}
              </Text>
            </View>
            <View layout={{ flexDirection: "row", gap: space.xs, flexShrink: 0 }}>
              {METRICS.map(({ value, label }) => (
                <Pill key={value} label={label} active={value === metric} onPress={() => onMetric(value)} />
              ))}
            </View>
          </View>
          {bars.length > 1 ? (
            <BarChart
              bars={bars}
              metric={metric}
              picked={picked}
              onPick={(key) => setPicked(key === picked ? null : key)}
            />
          ) : null}
        </SettingsForm>
      </SettingsSection>

      <SettingsSection title="By agent">
        {agents.map((agent) => (
          <Row
            key={agent.id}
            tile={<ProviderTile id={agent.id} name={agent.label} />}
            title={agent.label}
            detail={otherMetric(agent, metric)}
            value={formatUsage(agent, metric)}
          />
        ))}
      </SettingsSection>

      <SettingsSection
        title="By model"
        footer={models.length > shown.length ? `The top ${shown.length} of ${models.length} models.` : null}
      >
        {shown.map((model) => (
          <View key={`${model.providerId}:${model.id}`} layout={{ paddingBottom: space.md }}>
            <Row title={model.label} detail={otherMetric(model, metric)} value={formatUsage(model, metric)} />
            <Meter percent={top > 0 ? (amount(model, metric) / top) * 100 : 0} color={colors.accent} />
          </View>
        ))}
      </SettingsSection>

      <SettingsSection title="Tokens">
        <Row title="Read from cache" value={formatTokens(summary.cachedInputTokens)} />
        <Row title="Output" value={formatTokens(summary.outputTokens)} />
      </SettingsSection>
    </>
  );
}

const otherMetric = (item: { costUsd: number | null; totalTokens: number }, metric: UsageMetric): string =>
  metric === "cost" ? `${formatTokens(item.totalTokens)} tokens` : formatCost(item.costUsd);

/** One bar per day or week. Tapping anywhere in a bar's column picks it; the headline then shows its number. */
function BarChart({
  bars,
  metric,
  picked,
  onPick,
}: {
  bars: Array<UsageBar>;
  metric: UsageMetric;
  picked: string | null;
  onPick: (key: string) => void;
}) {
  const highest = Math.max(...bars.map((bar) => amount(bar, metric)), 0);
  return (
    <View layout={{ gap: space.sm }}>
      <View layout={{ flexDirection: "row", height: size.chart.height }}>
        {bars.map((bar) => {
          const value = amount(bar, metric);
          // Small but not zero still has to be visible.
          const height = highest > 0 && value > 0 ? Math.max(3, (value / highest) * size.chart.height) : 0;
          return (
            <Pressable
              key={bar.key}
              onPress={() => onPick(bar.key)}
              layout={{ flex: 1, height: size.chart.height, justifyContent: "flex-end", paddingHorizontal: 1 }}
            >
              <View
                layout={{ height }}
                style={{
                  cornerRadius: radius.bar,
                  background: colors.accent,
                  opacity: picked === null || picked === bar.key ? 1 : 0.35,
                }}
              />
            </Pressable>
          );
        })}
      </View>
      <View layout={{ height: 1 }} style={{ background: colors.border }} />
      <View layout={{ flexDirection: "row" }}>
        <Text {...typography.caption} color={colors.textFaint} layout={{ flex: 1 }}>
          {bars[0]!.label}
        </Text>
        <Text {...typography.caption} color={colors.textFaint} textAlign="end" layout={{ flex: 1 }}>
          Today
        </Text>
      </View>
    </View>
  );
}

function Row({
  tile,
  title,
  detail,
  value,
}: {
  tile?: ReactNode;
  title: string;
  detail?: string | null;
  value?: string;
}) {
  return (
    <View layout={{ flexDirection: "row", alignItems: "center", gap: space.md, paddingVertical: space.md }}>
      {tile}
      <View layout={{ flex: 1, gap: 2 }}>
        <Text {...typography.callout} color={colors.text} numberOfLines={1}>
          {title}
        </Text>
        {detail ? (
          <Text {...typography.footnote} color={colors.textMuted} numberOfLines={1}>
            {detail}
          </Text>
        ) : null}
      </View>
      {value ? (
        <Text {...typography.callout} fontWeight="semibold" color={colors.text} layout={{ flexShrink: 0 }}>
          {value}
        </Text>
      ) : null}
    </View>
  );
}
