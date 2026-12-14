import { createFileRoute } from "@tanstack/react-router";
import BackToChatPage from "../components/BackToChatPage";
import ArchiveView from "../views/ArchiveView";

/** Archived threads page (docs/features/thread-archive). */
function ArchiveLayout() {
  return (
    <BackToChatPage testId="archive-page">
      <ArchiveView />
    </BackToChatPage>
  );
}

export const Route = createFileRoute("/archive")({
  component: ArchiveLayout,
});
