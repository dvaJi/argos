import { createFileRoute } from "@tanstack/react-router";
import BackToChatPage from "../components/BackToChatPage";
import TriggersView from "../views/TriggersView";

/** Trigger runs page (docs/features/trigger-runs). */
function TriggersLayout() {
  return (
    <BackToChatPage testId="triggers-page">
      <TriggersView />
    </BackToChatPage>
  );
}

export const Route = createFileRoute("/triggers")({
  component: TriggersLayout,
});
