# Plan

- `src/lib/settings/usage.ts` holds the routes and pure helpers (formatting, limit wording, bars);
  `Usage.tsx` only draws. Two `useSettings` calls keep limits and usage apart.
- Both routes go over the event socket: the server scans logs and may wait on Claude's limits, longer
  than a quiet HTTP request survives.
- The chart is plain views in one color. Its headline doubles as the tooltip.
- Logos are 72 px PNGs made from `packages/ui/src/assets/llm-icons`; other providers show their initial.

## Risks

- The server treats Claude Code's input tokens as if they included cached ones. They don't, so Claude's
  estimated cost is too low, on the desktop too. The phone adds up the agents' totals to avoid the
  same gap in its token count; the cost needs a server fix.
