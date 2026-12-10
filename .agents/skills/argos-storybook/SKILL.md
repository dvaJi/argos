---
name: argos-storybook
description: Keep the @argos/ui Storybook up to date and write good fixtures (an ideal case plus edge cases). Use after editing a UI component that has stories (check its fixtures still cover the change), when a component has had many edits, when a new reusable component appears and may deserve stories, when a UI bug is found (add a fixture that reproduces it), when asked which components need stories, or when the user wants to see a UI change without running the full app.
---

# Argos Storybook

Storybook lives in `packages/ui` (`.storybook/`, `src/storybook/`). Read `packages/ui/src/storybook/README.md` for the mechanics. This skill covers **when** to add or update stories and **what** a good fixture set looks like.

Commands (run from the repo root):

```bash
bun run --filter @argos/ui storybook             # dev server on :6006 (run in background)
bun run --filter @argos/ui storybook:coverage    # stale stories + candidate components
bun run --filter @argos/ui storybook:shots -- <id-filter> [--theme light]
```

If Playwright's bundled Chromium isn't installed, prefix `shots` with `PW_CHANNEL=msedge` (or `chrome`) to use an installed browser. Screenshots land in `packages/ui/storybook-screenshots/<story-id>.png`. Read them to check the result.

## 1. Decide what needs work

Run `storybook:coverage` first. It reports two lists:

- **STALE**: a component changed in commits made after its stories or fixtures last changed. For each one, read those commits (`git show <hash> -- <file>`) and ask:
  - Did a prop get added, renamed or removed? Typecheck catches renames and removals, because fixtures use `satisfies Record<string, Props>`. A new optional prop is missed silently.
  - Is there a new visual state (loading, error, disabled, collapsed, empty)?
  - Did the layout change in a way an existing edge case should stress (wrapping, truncation, scrolling)?
  If so, add or update fixtures. If the change was purely internal (refactor, logic, no visual effect), leave the stories alone. Don't touch fixture files just to clear the report.
- **CANDIDATES**: components without stories, ranked by importers (reuse) and churn (recent commits). Use the criteria below before adding any.

Also act without running the report when:
- you just edited a component that has `*.stories.tsx` next to it;
- you created a component that matches the candidate criteria;
- a UI bug was reported: add a fixture that reproduces it *before* fixing, then confirm the fix in a screenshot.

### Is it a good candidate?

Add stories when **most** of these hold:
- **Reused**: imported in 2+ places, or clearly meant to be shared (`icons/`, chips, cards, list rows, dialogs, pickers).
- **Driven by props**: what it renders depends mostly on props, not on global stores or routes.
- **Has variants or states** worth seeing side by side (sizes, statuses, empty/loading/error, collapsed/expanded).
- **Fragile with data**: shows user or model text, file names, paths, counts or images, which are the things edge cases break.
- **Changes often**: high churn means regressions are likely.

Skip or postpone:
- **Pages, route components and layout shells** (`pages/`, `routes/`, `WindowSideBar`-style shells). They are too coupled to the app.
- **Components that are mostly data wiring**: they fetch and subscribe to many stores. If the visual part is valuable, suggest splitting out a presentational `XView` and story that instead, but don't do the split without asking.
- **Thin wrappers** around a shadcn primitive with no extra visuals.

When candidates come from the report rather than from your own edit, list the top 3 to 5 with a one-line reason each and ask before adding stories for all of them.

## 2. Write the fixtures

One file per component: `Component.fixtures.ts`, or `.tsx` if it holds JSX. Export one object with `satisfies Record<string, Props>`, where `Props = ComponentProps<typeof Component>`. Wire it up with `fixtureStories()`, following the existing examples:

- `src/components/chat/ChatAttachmentItem.fixtures.ts` (small and pure)
- `src/components/message/MessageBlockFileChanges.fixtures.ts` (data-shaped props, `frame` option)
- `src/components/chat/ChatInputBox.fixtures.tsx` (heavy component, stand-in slots, mocked bridge)

### The ideal case (always first, key `ideal`)

The ideal case is what the component looks like on a good day with **realistic** data:
- Real-looking values: actual file names (`x402.ts`, `screenshot.png`), plausible text, typical counts. No `foo`, `test`, `Lorem` or `asdf`.
- Typical sizes: the length or count a real user would usually produce, not the minimum.
- All commonly used optional props set the way the app usually sets them.
- Deterministic: no `Date.now()`, `Math.random()` or network images. Use `edge.sampleImageUrl` for images.

It's the design reference. If the ideal case looks wrong, fix that before anything else.

### Edge cases (only the ones that apply)

Go through the checklist and add a fixture for each category that **can actually happen** for this component. Name each fixture after what it stresses (`longName`, `brokenImage`, `hugeCounts`), not after a number.

| Category | Fixtures to consider | Shared value |
|---|---|---|
| Text length | empty, whitespace only, one character, long (2,000), extreme (20,000) | `edge.empty`, `edge.whitespace`, `edge.longText(n)` |
| Wrapping | no spaces, long URL, long path, long file name | `edge.unbreakable`, `edge.longUrl`, `edge.longPath`, `edge.longFileName` |
| Line breaks | many lines, repeated blank lines | `edge.multiline` |
| International text | right-to-left, CJK, emoji with joiners, accents | `edge.rtl`, `edge.emojiAndCjk` |
| Numbers | 0, 1 (singular label), very large, `null`/unknown | `edge.zero`, `edge.hugeNumber` |
| Collections | none, one, many (wrapping or scrolling), very many (performance, collapse thresholds) | build with `Array.from` |
| Media | missing thumbnail, broken URL, unusual aspect ratio | `edge.brokenImageUrl`, `edge.sampleImageUrl` |
| States | loading, error, disabled, generating, collapsed vs expanded | component props |
| Container | narrow width, wide width | `frame` option or a width prop |
| Platform | Windows paths (`\`), mixed separators | `String.raw\`a\b\c\`` |
| Optional props | everything optional left out | omit the props |

Rules:
- If a value will be reused across components, add it to `src/storybook/edgeCases.ts` rather than inlining it.
- Keep every fixture deterministic and offline.
- Don't duplicate cases: if two fixtures look the same in a screenshot, keep one.
- A thresholded behavior (for example "collapses above 5 files or 200 lines") deserves fixtures on both sides of the threshold.

### Stories file

```tsx
export default { title: "<Area>/<Component>", component: Component } satisfies Meta<typeof Component>;
const stories = fixtureStories(Component, componentFixtures /*, { frame } */);
export const Ideal = stories.ideal;
// …one export per fixture, in the same order…
export const Playground = stories.playground;
export const AllCases = stories.allCases;
```

- Exports must be statically named (CSF), so re-export each fixture. Don't destructure.
- `title` area follows the folder: `Chat/…`, `Message/…`, `Sidepanel/…`.
- Use `frame` to give the component realistic surroundings: chat-column width (`max-w-3xl`), or a block wrapper for inline elements so they don't stretch.
- Set `argTypes: { slot: { control: false } }` for props that take a ReactNode.
- Backend calls: unmocked routes return `null` and are logged once in the browser console. If the component needs data, mock the route with `parameters: { argos: { routes: { "<route.name>": () => value } } }`.

## 3. Verify

1. `bun run --filter @argos/ui typecheck`, then `bun run lint` and `bun run format`.
2. Start Storybook in the background if it isn't already up (`curl -fsS http://127.0.0.1:6006/index.json`). Never run it in the foreground.
3. `storybook:shots -- <component-id>--all-cases`, then read the PNG. A `✗` next to a story means a page error, so fix it.
4. Look critically at every edge case and report what you see: overflow, clipping, broken icons, wrong singular or plural labels, layout jumps. Edge cases exist to find bugs, so a newly exposed problem is a finding to report (or fix, if that's the task), not something to hide by deleting the fixture.

## 4. Report

Tell the user, briefly:
- which components got new or updated stories, and why (stale commits, candidate criteria, bug repro);
- the edge cases that exposed real problems, with the screenshot;
- the candidates you deliberately skipped, and why.
