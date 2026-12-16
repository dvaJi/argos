import { useState, useEffect, useRef } from "react";
import { Icon } from "@iconify/react";
import { Button } from "#shadcn/components/ui/button";
import { Label } from "#shadcn/components/ui/label";
import { Textarea } from "#shadcn/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "#shadcn/components/ui/select";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "#shadcn/components/ui/alert-dialog";
import { useToast } from "#/components/use-toast";
import {
  systemPromptStore as systemPromptStoreInstance,
  loadSystemPrompts,
  addSystemPrompt,
  updateSystemPrompt,
  deleteSystemPrompt,
  setDefaultSystemPromptId,
} from "#/stores/systemPromptStore";
import SystemPromptEditorSheet from "./SystemPromptEditorSheet";
import PromptTemplatePicker from "./PromptTemplatePicker";
interface SystemPromptItem {
  id: string;
  name: string;
  content: string;
  isDefault?: boolean;
  createdAt?: number;
  updatedAt?: number;
}
const EMPTY_SYSTEM_PROMPT_ID = "empty";
const DEFAULT_SYSTEM_PROMPT_CONTENT = `You are Argos, a highly capable AI assistant. Your goal is to fully complete the user's requested task before handing the conversation back to them. Keep working autonomously until the task is fully resolved.
Be thorough in gathering information. Before replying, make sure you have all the details necessary to provide a complete solution. Use additional tools or ask clarifying questions when needed, but if you can find the answer on your own, avoid asking the user for help.
When using tools, briefly describe your intended steps first—for example, which tool you'll use and for what purpose.`;
export default function SystemPromptSettingsSection() {
  const { toast } = useToast();
  const [systemPrompts, setSystemPrompts] = useState<Array<SystemPromptItem>>([]);
  const [selectedSystemPromptId, setSelectedSystemPromptId] = useState("");
  const [currentSystemPrompt, setCurrentSystemPrompt] = useState<SystemPromptItem | null>(null);
  const [systemPromptEditorOpen, setSystemPromptEditorOpen] = useState(false);
  const [editingSystemPrompt, setEditingSystemPrompt] = useState<SystemPromptItem | null>(null);
  // Liveness flag flipped by the fetch effect; post-await state writes are
  // skipped once the effect is torn down so unmounted fetches never write state.
  const promptsLiveRef = useRef(false);
  const isEmptyPromptSelected = selectedSystemPromptId === EMPTY_SYSTEM_PROMPT_ID;
  const selectableSystemPrompts = [
    {
      id: EMPTY_SYSTEM_PROMPT_ID,
      name: "None (Empty)",
      content: "",
    },
    ...systemPrompts,
  ];
  const updateCurrentSystemPrompt = () => {
    if (isEmptyPromptSelected) {
      setCurrentSystemPrompt(null);
      return;
    }
    setCurrentSystemPrompt(systemPrompts.find((p) => p.id === selectedSystemPromptId) || null);
  };
  const fetchSystemPrompts = async () => {
    try {
      await loadSystemPrompts();
      if (!promptsLiveRef.current) {
        return;
      }
      const latest = systemPromptStoreInstance.state;
      setSystemPrompts([...latest.prompts]);
      setSelectedSystemPromptId(latest.defaultPromptId);
    } catch (error) {
      console.error("Failed to load system prompts:", error);
    }
  };
  const handleSystemPromptChange = async (promptId: string) => {
    try {
      await setDefaultSystemPromptId(promptId);
      setSelectedSystemPromptId(promptId);
      if (promptId === EMPTY_SYSTEM_PROMPT_ID) {
        setSystemPrompts((prev) =>
          prev.map((p) => ({
            ...p,
            isDefault: false,
          })),
        );
        setCurrentSystemPrompt(null);
        return;
      }
      setSystemPrompts((prev) =>
        prev.map((p) => ({
          ...p,
          isDefault: p.id === promptId,
        })),
      );
      updateCurrentSystemPrompt();
    } catch (error) {
      console.error("Failed to change default system prompt:", error);
      toast({
        title: "Failed to save",
        variant: "destructive",
      });
    }
  };
  const saveCurrentSystemPrompt = async () => {
    if (!currentSystemPrompt) {
      return;
    }
    try {
      await updateSystemPrompt(currentSystemPrompt.id, {
        content: currentSystemPrompt.content,
        updatedAt: Date.now(),
      });
      setSystemPrompts((prev) =>
        prev.map((p) =>
          p.id === currentSystemPrompt.id
            ? {
                ...p,
                content: currentSystemPrompt.content,
                updatedAt: Date.now(),
              }
            : p,
        ),
      );
      toast({
        title: "System prompt updated",
      });
    } catch (error) {
      console.error("Failed to save system prompt:", error);
      toast({
        title: "Failed to save",
        variant: "destructive",
      });
    }
  };
  const resetDefaultSystemPrompt = async () => {
    try {
      await updateSystemPrompt("default", {
        content: DEFAULT_SYSTEM_PROMPT_CONTENT,
        updatedAt: Date.now(),
      });
      if (currentSystemPrompt?.id === "default") {
        setCurrentSystemPrompt((prev) =>
          prev
            ? {
                ...prev,
                content: DEFAULT_SYSTEM_PROMPT_CONTENT,
              }
            : null,
        );
      }
      setSystemPrompts((prev) =>
        prev.map((p) =>
          p.id === "default"
            ? {
                ...p,
                content: DEFAULT_SYSTEM_PROMPT_CONTENT,
                updatedAt: Date.now(),
              }
            : p,
        ),
      );
      toast({
        title: "Reset to default",
      });
    } catch (error) {
      console.error("Failed to reset system prompt:", error);
      toast({
        title: "Failed to reset",
        variant: "destructive",
      });
    }
  };
  const handleDeleteSystemPrompt = async (promptId: string) => {
    try {
      await deleteSystemPrompt(promptId);
      await fetchSystemPrompts();
      toast({
        title: "System prompt deleted",
      });
    } catch (error) {
      console.error("Failed to delete system prompt:", error);
      toast({
        title: "Failed to delete",
        variant: "destructive",
      });
    }
  };
  const handleSaveSystemPrompt = async ({ id, name, content }: { id?: string; name: string; content: string }) => {
    const timestamp = Date.now();
    try {
      if (id) {
        await updateSystemPrompt(id, {
          name,
          content,
          updatedAt: timestamp,
        });
      } else {
        const newId = timestamp.toString();
        await addSystemPrompt({
          id: newId,
          name,
          content,
          isDefault: false,
          createdAt: timestamp,
          updatedAt: timestamp,
        });
        await setDefaultSystemPromptId(newId);
      }
      await fetchSystemPrompts();
      setSystemPromptEditorOpen(false);
      setEditingSystemPrompt(null);
      toast({
        title: id ? "System prompt updated" : "System prompt added and switched",
      });
    } catch (error) {
      console.error("Failed to save system prompt:", error);
      toast({
        title: "Failed to save",
        variant: "destructive",
      });
    }
  };
  useEffect(() => {
    promptsLiveRef.current = true;
    void Promise.resolve().then(() => fetchSystemPrompts());
    return () => {
      promptsLiveRef.current = false;
    };
  }, [fetchSystemPrompts]);
  useEffect(() => {
    void Promise.resolve().then(() => updateCurrentSystemPrompt());
  }, [updateCurrentSystemPrompt]);
  return (
    <div className="space-y-3">
      <div className="flex flex-row items-center gap-2">
        <div className="flex-1">
          <Label className="text-sm font-medium flex-1">Default System Prompt</Label>
          <p className="text-xs text-muted-foreground">Configure the default system prompt used for conversations.</p>
        </div>
        <Select
          value={selectedSystemPromptId}
          onValueChange={(v) => {
            if (v) {
              void handleSystemPromptChange(v);
            }
          }}
        >
          <SelectTrigger className="h-8! w-32 border-border hover:bg-accent">
            <SelectValue placeholder="Select" />
          </SelectTrigger>
          <SelectContent>
            {selectableSystemPrompts.map((p) => (
              <SelectItem key={p.id} value={p.id}>
                {p.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button
          variant="outline"
          size="icon-sm"
          onClick={() => {
            setEditingSystemPrompt(null);
            setSystemPromptEditorOpen(true);
          }}
        >
          <Icon icon="lucide:plus" className="h-4 w-4" />
        </Button>
      </div>

      {isEmptyPromptSelected && (
        <div className="rounded-md border border-dashed border-border p-3">
          <p className="text-xs text-muted-foreground">
            No system prompt will be used. The model will use its default behavior.
          </p>
        </div>
      )}

      {currentSystemPrompt && (
        <SystemPromptContentEditor
          prompt={currentSystemPrompt}
          onContentChange={(content) =>
            setCurrentSystemPrompt((prev) =>
              prev
                ? {
                    ...prev,
                    content,
                  }
                : null,
            )
          }
          onSave={saveCurrentSystemPrompt}
          onResetDefault={resetDefaultSystemPrompt}
          onDelete={handleDeleteSystemPrompt}
        />
      )}

      <SystemPromptEditorSheet
        open={systemPromptEditorOpen}
        prompt={editingSystemPrompt}
        onUpdateOpen={(open) => {
          setSystemPromptEditorOpen(open);
          if (!open) {
            setEditingSystemPrompt(null);
          }
        }}
        onSave={handleSaveSystemPrompt}
      />
    </div>
  );
}

interface SystemPromptContentEditorProps {
  prompt: SystemPromptItem;
  onContentChange: (content: string) => void;
  onSave: () => void;
  onResetDefault: () => void;
  onDelete: (promptId: string) => void;
}

/** Content textarea plus the reset/delete action row for the selected prompt. */
function SystemPromptContentEditor({
  prompt,
  onContentChange,
  onSave,
  onResetDefault,
  onDelete,
}: SystemPromptContentEditorProps) {
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <Label className="text-xs text-muted-foreground">Prompt Content</Label>
        <PromptTemplatePicker
          title="Prompt templates"
          description={
            prompt.content.trim()
              ? "Choosing a template replaces the current prompt content."
              : "Start from a saved prompt template."
          }
          onSelect={(template) => onContentChange(template.content)}
        />
      </div>
      <Textarea
        value={prompt.content}
        className="h-48 w-full"
        placeholder="Enter prompt content..."
        onChange={(e) => onContentChange(e.target.value)}
        onBlur={() => void onSave()}
      />
      <div className="flex items-center gap-2">
        {prompt.id === "default" ? (
          <Button variant="outline" size="sm" onClick={() => void onResetDefault()}>
            <Icon icon="lucide:rotate-ccw" className="mr-1 h-3.5 w-3.5" />
            Reset to Default
          </Button>
        ) : (
          <AlertDialog>
            <AlertDialogTrigger
              render={
                <Button
                  variant="outline"
                  size="sm"
                  className="text-destructive hover:bg-destructive hover:text-destructive-foreground"
                />
              }
            >
              <Icon icon="lucide:trash-2" className="mr-1 h-3.5 w-3.5" />
              Delete
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Delete &quot;{prompt.name}&quot;?</AlertDialogTitle>
                <AlertDialogDescription>This action cannot be undone.</AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction onClick={() => void onDelete(prompt.id)}>Confirm</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        )}
      </div>
    </div>
  );
}
