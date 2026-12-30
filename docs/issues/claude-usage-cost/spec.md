# Usage: Claude Code cost and tokens are wrong

## Problem

The usage view reads Claude Code's session files to show tokens and an estimated cost. Four things
were off:

1. Claude's `input_tokens` leaves out cached and cache-write tokens, but the totals and the cost take
   `inputTokens` as the whole prompt and subtract them. New input came out as 0 and the total was too low.
2. Claude Code writes a reply once per content block, repeating the reply's usage on each line. Every
   line was added, so output and cached tokens were counted several times.
3. Prices were looked up under a `claude-code` provider, which the model catalog doesn't have, so the
   built-in table was always used. It priced every Opus at the old Opus 4 rate, three times the current one.
4. With the whole prompt as input, a session's sum would wrongly pick the long-context price of models
   that have one.

OpenCode's `tokens.input` leaves out cached tokens too (its `total` confirms it).

## Acceptance criteria

- A reply counts once, however many lines it has.
- Input includes cached and cache-write tokens for Claude Code and OpenCode.
- Claude Code models use the catalog's Anthropic prices; the built-in table is only a fallback.
- The long-context price depends on the size of a request, not of the session.
