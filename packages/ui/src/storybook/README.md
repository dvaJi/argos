# Storybook (component workbench)

Render `@argos/ui` components in isolation, with no daemon or Electron. Use it to try ideal data and edge cases quickly.

```bash
bun run --filter @argos/ui storybook          # http://127.0.0.1:6006
bun run --filter @argos/ui storybook:shots    # screenshot every story (needs Storybook running)
bun run --filter @argos/ui storybook:shots -- chatinputbox --theme light
bun run --filter @argos/ui storybook:coverage # stale stories + components worth adding
```

For when to add or update stories and how to choose ideal and edge cases, see the `argos-storybook` skill (`.agents/skills/argos-storybook/SKILL.md`).

`storybook:shots` writes PNGs to `packages/ui/storybook-screenshots/` (gitignored). Set `PW_CHANNEL=msedge` (or `chrome`) to use an installed browser instead of Playwright's bundled Chromium.

## Fixtures: ideal case + edge cases

Each component gets a `Component.fixtures.ts(x)` with named prop sets: `ideal` first, then the edge cases. Build those from the shared values in `edgeCases.ts` (long text, unbreakable strings, broken images, RTL, huge numbers, and so on). `fixtureStories()` turns the fixtures into:

- **one story per fixture**: the sidebar is your list of one-click presets;
- **Playground**: a `preset` dropdown in Controls loads a fixture's props, which you can then tweak;
- **All cases**: every fixture side by side, the fastest way to spot the one that breaks.

```tsx
const stories = fixtureStories(MyComponent, myComponentFixtures);
export const Ideal = stories.ideal;
export const LongName = stories.longName;
export const Playground = stories.playground;
export const AllCases = stories.allCases;
```

When a UI bug turns up, add the input that caused it as a fixture. From then on it's checked on every change.

## Backend calls

`mockBridge.ts` installs a stub `window.argos`. Unmocked routes resolve to `null`, and each one is logged once in the browser console. To mock a route for a story, set:

```ts
parameters: { argos: { routes: { "skills.listMetadata": () => [] } } }
```

## Notes

- Storybook reuses `packages/ui/vite.config.ts` (aliases, Tailwind, React Compiler). It drops only the router codegen plugin and the multi-page build inputs (see `.storybook/main.ts`).
- The repo is on TypeScript 7, which Storybook can't read for prop docs. Controls are therefore inferred from fixture args rather than from prop types.
