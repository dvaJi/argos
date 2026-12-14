import type { Meta } from "@storybook/react-vite";
import { fixtureStories } from "#/storybook/fixtureStories";
import TriggerRunsView from "./TriggerRunsView";
import { triggerRunsViewFixtures } from "./TriggerRunsView.fixtures";

export default { title: "Triggers/TriggerRunsView", component: TriggerRunsView } satisfies Meta<typeof TriggerRunsView>;

const stories = fixtureStories(TriggerRunsView, triggerRunsViewFixtures);
export const Ideal = stories.ideal;
export const NoTriggers = stories.noTriggers;
export const NoRuns = stories.noRuns;
export const Loading = stories.loading;
export const LoadFailed = stories.loadFailed;
export const OnlyFailedNone = stories.onlyFailedNone;
export const FirstRun = stories.firstRun;
export const LongQueue = stories.longQueue;
export const HostileText = stories.hostileText;
export const Playground = stories.playground;
export const AllCases = stories.allCases;
