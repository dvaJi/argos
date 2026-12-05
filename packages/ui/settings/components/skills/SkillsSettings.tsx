import { useState, useEffect } from "react";
import { Icon } from "@iconify/react";
import { Separator } from "#shadcn/components/ui/separator";
import { Switch } from "#shadcn/components/ui/switch";
import { Button } from "#shadcn/components/ui/button";
import { Input } from "#shadcn/components/ui/input";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "#shadcn/components/ui/alert-dialog";
import { useToast } from "#/components/use-toast";
import { useSkillsStore, loadSkills, uninstallSkill } from "#/stores/skillsStore";
import { createConfigClient } from "#api/ConfigClient";
import { isBrowserMode } from "#api/runtimeKind";
import { onIpcChannel } from "#api/runtime";
import type { SkillMetadata } from "@argos/shared/types/skill";
import SkillCard from "./SkillCard";
import SkillInstallDialog from "./SkillInstallDialog";
import SkillEditorSheet from "./SkillEditorSheet";
import SkillsSourceTabs from "./SkillsSourceTabs";
import SyncStatusSection from "./SyncStatusSection";
import SyncPromptDialog from "./SyncPromptDialog";
import { SkillSyncDialog } from "./SkillSyncDialog";
import SettingsPageShell from "../control-center/SettingsPageShell";
import { useRouter } from "@tanstack/react-router";
import GuidedOnboardingOverlay from "#/components/onboarding/GuidedOnboardingOverlay";
import { useGuidedOnboardingStep } from "#/composables/useGuidedOnboardingStep";
import { createWindowClient } from "#api/WindowClient";
import { continueGuidedOnboardingFromSettings } from "../../lib/guidedOnboardingSettings";
const configClient = createConfigClient();
const windowClient = createWindowClient();
export default function SkillsSettings() {
  const { toast } = useToast();
  const router = useRouter();
  const skillsGuide = useGuidedOnboardingStep("skills");
  const [skillsGuideTargetEl, setSkillsGuideTargetEl] = useState<HTMLButtonElement | null>(null);
  const continueSkillsGuide = async (state: Awaited<ReturnType<typeof skillsGuide.completeStep>>) => {
    await continueGuidedOnboardingFromSettings({
      state,
      navigate: async (to) => {
        await router.navigate({ to: to as any });
      },
      pathname: router.state.location.pathname,
      windowClient,
    });
  };
  const skillsStore = useSkillsStore();
  // Importing/exporting skills to other coding tools reads their folders on the
  // desktop machine; the daemon serves none of the `skillsync.*` routes.
  const skillSyncAvailable = !isBrowserMode();
  const [searchQuery, setSearchQuery] = useState("");
  const [activeTab, setActiveTab] = useState<string>("all");
  const [draftSuggestionsEnabled, setDraftSuggestionsEnabled] = useState(false);
  const [installDialogOpen, setInstallDialogOpen] = useState(false);
  const [syncDialogOpen, setSyncDialogOpen] = useState(false);
  const [syncMode, setSyncMode] = useState<"import" | "export">("import");
  const [importSelection, setImportSelection] = useState<{
    toolId: string;
    skills: Array<string>;
  } | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingSkill, setEditingSkill] = useState<SkillMetadata | null>(null);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [deletingSkill, setDeletingSkill] = useState<SkillMetadata | null>(null);
  const skills = skillsStore.skills;
  const loading = skillsStore.loading;
  const filteredSkills = (() => {
    let result = skills;
    if (activeTab !== "all") {
      result = result.filter((s) => {
        const sourceId = s.sourceId ?? s.source ?? "unknown";
        return sourceId === activeTab;
      });
    }
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      result = result.filter((s) => s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q));
    }
    return result;
  })();
  useEffect(() => {
    let cancelled = false;
    const init = async () => {
      const enabled = skillSyncAvailable
        ? await configClient.getSkillDraftSuggestionsEnabled().catch(() => false)
        : false;
      if (cancelled) {
        return;
      }
      setDraftSuggestionsEnabled(enabled ?? false);
      await loadSkills();
    };
    init();
    const handleSkillEvent = () => loadSkills();
    const unsubscribers = [
      onIpcChannel("skill:installed", handleSkillEvent),
      onIpcChannel("skill:uninstalled", handleSkillEvent),
      onIpcChannel("skill:metadata-updated", handleSkillEvent),
    ];
    return () => {
      cancelled = true;
      unsubscribers.forEach((unsubscribe) => unsubscribe());
    };
  }, []);
  const openEditor = (skill: SkillMetadata) => {
    setEditingSkill(skill);
    setEditorOpen(true);
  };
  const confirmDelete = (skill: SkillMetadata) => {
    setDeletingSkill(skill);
    setDeleteDialogOpen(true);
  };
  const handleDelete = async () => {
    if (!deletingSkill) {
      return;
    }
    const result = await uninstallSkill(deletingSkill.name);
    if (result.success) {
      toast({
        title: "Skill deleted",
        description: `"${deletingSkill.name}" removed`,
      });
    } else {
      toast({
        title: "Delete failed",
        description: result.error,
        variant: "destructive",
      });
    }
    setDeleteDialogOpen(false);
    setDeletingSkill(null);
  };
  const handleDraftSuggestionsToggle = async (value: boolean | string) => {
    const normalized = typeof value === "string" ? value === "true" : Boolean(value);
    setDraftSuggestionsEnabled(normalized);
    await configClient.setSkillDraftSuggestionsEnabled(normalized);
  };
  return (
    <>
      <SettingsPageShell
        title="Skills"
        description="Manage agent skills"
        eyebrow="Knowledge"
        data-testid="settings-skills-page"
        actions={
          <>
            <div className="relative">
              <Icon
                icon="lucide:search"
                className="absolute left-2.5 top-1/2 w-4 h-4 -translate-y-1/2 text-muted-foreground"
              />
              <Input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search skills..."
                className="h-8 w-48 pl-8"
              />
            </div>
            {skillSyncAvailable && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setImportSelection(null);
                  setSyncMode("export");
                  setSyncDialogOpen(true);
                }}
              >
                <Icon icon="lucide:upload" className="w-4 h-4 mr-1" />
                Export
              </Button>
            )}
            <Button ref={setSkillsGuideTargetEl} size="sm" onClick={() => setInstallDialogOpen(true)}>
              <Icon icon="lucide:plus" className="w-4 h-4 mr-1" />
              Add Skill
            </Button>
          </>
        }
      >
        <SkillsSourceTabs skills={skills} activeTab={activeTab} onTabChange={setActiveTab} />

        <div>
          <Separator className="my-4" />

          {skillSyncAvailable && (
            <>
              <div className="mb-4 rounded-lg border px-4 py-3 flex items-start justify-between gap-4">
                <div className="space-y-1">
                  <div className="text-sm font-medium">Draft Suggestions</div>
                  <p className="text-xs text-muted-foreground">Show skill suggestions from external tools</p>
                </div>
                <Switch checked={draftSuggestionsEnabled} onCheckedChange={handleDraftSuggestionsToggle} />
              </div>

              <div className="mb-4">
                <SyncStatusSection
                  onImport={(toolId, selectedSkills) => {
                    setImportSelection({
                      toolId,
                      skills: selectedSkills,
                    });
                    setSyncMode("import");
                    setSyncDialogOpen(true);
                  }}
                />
              </div>

              <Separator className="mb-4" />
            </>
          )}

          {loading && (
            <div className="space-y-3 pb-4 animate-pulse">
              {[1, 2, 3, 4].map((i) => (
                <div key={i} className="rounded-xl border p-4">
                  <div className="space-y-3">
                    <div className="h-4 w-40 rounded bg-muted/60" />
                    <div className="h-3 w-full rounded bg-muted/40" />
                    <div className="h-3 w-3/4 rounded bg-muted/30" />
                  </div>
                </div>
              ))}
            </div>
          )}

          {!loading && filteredSkills.length === 0 && (
            <div className="flex flex-col items-center justify-center py-8">
              <Icon icon="lucide:wand-sparkles" className="w-12 h-12 text-muted-foreground/50 mb-4" />
              <p className="text-muted-foreground text-sm">
                {searchQuery
                  ? "No results"
                  : activeTab === "all"
                    ? "No skills installed"
                    : `No skills from this source`}
              </p>
            </div>
          )}

          {!loading && filteredSkills.length > 0 && (
            <div className="flex flex-col gap-2 pb-4">
              {filteredSkills.map((skill) => (
                <SkillCard
                  key={skill.name}
                  skill={skill}
                  onEdit={() => openEditor(skill)}
                  onDelete={() => confirmDelete(skill)}
                  onClick={() => openEditor(skill)}
                />
              ))}
            </div>
          )}
        </div>

        <SkillInstallDialog
          open={installDialogOpen}
          onOpenChange={setInstallDialogOpen}
          onInstalled={() => loadSkills()}
        />
        {skillSyncAvailable && (
          <SkillSyncDialog
            key={`${syncMode}:${importSelection?.toolId ?? "generic"}:${syncDialogOpen ? "open" : "closed"}`}
            open={syncDialogOpen}
            onOpenChange={(open) => {
              setSyncDialogOpen(open);
              if (!open) {
                setImportSelection(null);
              }
            }}
            mode={syncMode}
            initialToolId={syncMode === "import" ? importSelection?.toolId : undefined}
            initialSkills={syncMode === "import" ? importSelection?.skills : undefined}
            onCompleted={() => loadSkills()}
          />
        )}
        <SkillEditorSheet
          open={editorOpen}
          onOpenChange={setEditorOpen}
          skill={editingSkill}
          onSaved={() => loadSkills()}
        />
        {skillSyncAvailable && (
          <SyncPromptDialog
            onImport={() => {
              setImportSelection(null);
              setSyncMode("import");
              setSyncDialogOpen(true);
            }}
            onClose={() => {}}
          />
        )}

        <AlertDialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Delete Skill</AlertDialogTitle>
              <AlertDialogDescription>Delete "{deletingSkill?.name}"?</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction
                className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                onClick={handleDelete}
              >
                Delete
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </SettingsPageShell>
      <GuidedOnboardingOverlay
        visible={skillsGuide.showGuide && Boolean(skillsGuideTargetEl)}
        containerEl={null}
        targetEl={skillsGuideTargetEl}
        eyebrow="Guided Onboarding"
        title="Add skills"
        description="Skills teach your agents reusable workflows. Add one, or import skills from other tools."
        stepIndex={skillsGuide.stepIndex}
        totalSteps={skillsGuide.totalSteps}
        closeLabel="Close"
        backLabel={skillsGuide.canGoPrevious ? "Back" : undefined}
        secondaryLabel="Skip"
        expertLabel="Skip All"
        primaryLabel="Next"
        onClose={skillsGuide.dismissGuide}
        onBack={async () => continueSkillsGuide(await skillsGuide.activatePreviousStep())}
        onSecondary={async () => continueSkillsGuide(await skillsGuide.skipStep())}
        onExpert={async () => continueSkillsGuide(await skillsGuide.forceComplete())}
        onPrimary={async () => continueSkillsGuide(await skillsGuide.completeStep())}
      />
    </>
  );
}
