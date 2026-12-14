import { createFileRoute } from "@tanstack/react-router";
import BackToChatPage from "../components/BackToChatPage";
import UsageView from "../views/UsageView";

/** Token usage and cost page (docs/features/usage-view). */
function UsageLayout() {
  return (
    <BackToChatPage testId="usage-page">
      <UsageView />
    </BackToChatPage>
  );
}

export const Route = createFileRoute("/usage")({
  component: UsageLayout,
});
