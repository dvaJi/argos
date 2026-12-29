# Usage on the phone

## User need

Away from the computer there is no way to see whether a plan has quota left before starting a long
task, or what agents have been using. The desktop has a Usage view; the phone has nothing. The
phone's provider list is also a long A–Z list where the few that are set up are hard to find.

## Goal

Show plan limits and usage in the phone's settings, and make the provider list easy to scan.

## Acceptance criteria

1. *Settings → Usage* shows each plan the server reports: percent left per window, when it resets, and
   a warning when it is used faster than time passes. State is always written out, not only colored.
2. It shows cost or tokens for 24 hours, 7, 30 or 90 days: total, a bar per day (per week for 90
   days), by agent and by model. Tapping a bar shows that day's number.
3. Limits and usage load separately: one failing or waiting doesn't hide the other.
4. The screen says that cost is an estimate at API prices, not a bill.
5. *Providers* groups what is on, what has a key but is off, and the rest, with logos for well-known
   providers. One that is on but lacks a needed key says so.

## Constraints

- Mobile only: uses the existing `usage.getStats` and `usage.getLimits` routes.
- A provider's key never reaches the screen, only whether there is one.

## Non-goals

- Alerts when a limit is near, usage per chat, filtering by agent, checking whether a saved key works.

## Open questions

None.
