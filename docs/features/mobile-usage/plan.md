# Plan

- `src/lib/settings/usage.ts` holds the routes and pure helpers (formatting, limit wording, bars);
  `Usage.tsx` only draws. Two `useSettings` calls keep limits and usage apart.
- Both routes go over the event socket: the server scans logs and may wait on Claude's limits, longer
  than a quiet HTTP request survives.
- The chart is plain views in one color. Its headline doubles as the tooltip.
- Logos are 72 px PNGs made from `packages/ui/src/assets/llm-icons`; other providers show their initial.

## Risks

- Without the server fix in `docs/issues/claude-usage-cost` (a separate pull request), Claude Code's
  cost shows far too high: its replies are counted several times, at outdated prices.
