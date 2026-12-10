import type { ComponentType, ReactNode } from "react";
import { useArgs, useEffect } from "storybook/preview-api";
import { unsafeCoerce } from "@argos/shared/lib/coerce";

// Plain CSF story objects; Storybook's StoryObj<P> can't be satisfied for a
// generic P (props interfaces aren't index-signature Args), and CSF doesn't need it.
type FixtureStory = {
  name: string;
  args?: object;
  argTypes?: object;
  parameters?: object;
  render: (args: never) => ReactNode;
};

const toLabel = (key: string) => {
  const spaced = key.replaceAll(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
};

type PlaygroundArgs<P> = P & { preset: string };

/**
 * Turns a component's fixtures (`{ ideal: props, longName: props, ... }`) into:
 *
 * - one story per fixture — the sidebar is the list of one-click presets;
 * - `playground`: a "preset" dropdown in Controls that loads a fixture's
 *   full props into the controls, which you can then tweak individually;
 * - `allCases`: every fixture rendered side by side (fastest way to spot the
 *   one that breaks; also what the screenshot script captures in one image).
 *
 * CSF needs statically named exports, so a stories file re-exports the parts:
 *
 *   const stories = fixtureStories(Chip, fixtures);
 *   export const Ideal = stories.ideal;
 *   export const Playground = stories.playground;
 */
export function fixtureStories<P extends object, K extends string>(
  Component: ComponentType<P>,
  fixtures: Record<K, P>,
  options: { frame?: (node: ReactNode) => ReactNode } = {},
) {
  const frame = options.frame ?? ((node) => node);
  const keys = Object.keys(fixtures) as Array<K>;
  const perFixture = Object.fromEntries(
    keys.map((key): [K, FixtureStory] => [
      key,
      {
        name: toLabel(key),
        args: fixtures[key],
        render: (args: P) => <>{frame(<Component {...args} />)}</>,
      },
    ]),
  ) as Record<K, FixtureStory>;

  const playground: FixtureStory = {
    name: "Playground",
    args: { ...fixtures[keys[0]], preset: keys[0] } as PlaygroundArgs<P>,
    argTypes: {
      preset: {
        description: "Load a fixture's props into the controls",
        options: keys,
        control: { type: "select", labels: Object.fromEntries(keys.map((key) => [key, toLabel(key)])) },
        table: { category: "Fixtures" },
      },
    } as never,
    render: function Render() {
      const [args, updateArgs] = useArgs<PlaygroundArgs<P>>();
      const { preset, ...props } = args;
      useEffect(() => {
        const fixture = fixtures[preset as K];
        if (fixture) {
          const cleared = Object.fromEntries(
            Object.keys(props)
              .filter((key) => !Object.hasOwn(fixture, key))
              .map((key) => [key, undefined]),
          );
          updateArgs({ ...cleared, ...fixture, preset } as PlaygroundArgs<P>);
        }
      }, [preset]);
      return <>{frame(<Component {...unsafeCoerce<P>(props)} />)}</>;
    },
  };

  const allCases: FixtureStory = {
    name: "All cases",
    parameters: { controls: { disable: true } },
    render: () => (
      <div className="flex flex-col gap-6">
        {keys.map((key) => (
          <section key={key} className="flex flex-col gap-2">
            <h3 className="font-mono text-[11px] tracking-wide text-muted-foreground">{toLabel(key)}</h3>
            {frame(<Component {...fixtures[key]} />)}
          </section>
        ))}
      </div>
    ),
  };

  return { ...perFixture, playground, allCases };
}
