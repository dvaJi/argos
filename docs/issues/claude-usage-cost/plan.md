# Plan

- `localUsageScanner.ts`: keep the last usage per `message.id`, then sum per model. Lines without an id
  each count, as before. Finalize the SQLite statement so OpenCode's database isn't kept open.
- `UsageStatRecord.contextTokens`: optional average prompt per request, used to pick the price tier.
  It isn't stored; rows from the database hold one turn and keep using `inputTokens`.
- `modelCost.ts`: look `claude-code` up as `anthropic`.
- `usageStatsAggregator.ts`: current fallback prices for Opus and Haiku, old ones for Opus 4 and 4.1.

## Limits

- The tier uses a session's average prompt, so a session that crosses the limit midway is approximate.
- Cache writes are priced at the catalog's single rate; one-hour cache writes cost more.
- Turns of the built-in Argos agent (Pi) have the same input problem, but report their own cost. Fixing
  them also needs a decision about rows already stored, so they are left for a separate change.
