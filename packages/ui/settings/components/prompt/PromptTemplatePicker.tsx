import { useEffect, useState } from "react";
import { Icon } from "@iconify/react";
import { Badge } from "#shadcn/components/ui/badge";
import { Button } from "#shadcn/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "#shadcn/components/ui/dialog";
import { Input } from "#shadcn/components/ui/input";
import { Label } from "#shadcn/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "#shadcn/components/ui/select";
import { Textarea } from "#shadcn/components/ui/textarea";
import { createConfigClient } from "#api/ConfigClient";
import { useToast } from "#/components/use-toast";
import {
  ALL_CATEGORIES,
  ALL_TAGS,
  UNCATEGORIZED_CATEGORY,
  buildPromptTemplateOptions,
  collectPromptTemplateCategories,
  collectPromptTemplateTags,
  filterPromptTemplateOptions,
} from "#/lib/promptTemplates";
import type { PromptTemplateOption } from "#/lib/promptTemplates";

const configClient = createConfigClient();

export interface PromptTemplatePickerProps {
  /** Called with the chosen template so the host field can apply its content. */
  onSelect: (template: PromptTemplateOption) => void;
  label?: string;
  title?: string;
  description?: string;
  includeCustomPrompts?: boolean;
  includeSystemPrompts?: boolean;
  enableAiGeneration?: boolean;
  variant?: "default" | "outline" | "secondary" | "ghost";
  size?: "default" | "sm" | "icon" | "icon-sm";
  className?: string;
}

type PickerMode = "templates" | "ai";

/**
 * "Use template" action for prompt/instruction fields. Opens a picker that
 * searches the saved custom and system prompts, filters custom templates by
 * category/tag, and can draft a prompt with the configured default model.
 */
export default function PromptTemplatePicker({
  onSelect,
  label = "Use template",
  title = "Use a template",
  description = "Pick a saved prompt template to fill this field. You can edit it afterwards.",
  includeCustomPrompts = true,
  includeSystemPrompts = true,
  enableAiGeneration = true,
  variant = "outline",
  size = "sm",
  className,
}: PromptTemplatePickerProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" variant={variant} size={size} className={className} onClick={() => setOpen(true)}>
        <Icon icon="lucide:library-big" className="mr-1 h-4 w-4" />
        {label}
      </Button>
      {open && (
        <PromptTemplatePickerDialog
          open={open}
          onOpenChange={setOpen}
          title={title}
          description={description}
          includeCustomPrompts={includeCustomPrompts}
          includeSystemPrompts={includeSystemPrompts}
          enableAiGeneration={enableAiGeneration}
          onSelect={(template) => {
            onSelect(template);
            setOpen(false);
          }}
        />
      )}
    </>
  );
}

interface PromptTemplatePickerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  includeCustomPrompts: boolean;
  includeSystemPrompts: boolean;
  enableAiGeneration: boolean;
  onSelect: (template: PromptTemplateOption) => void;
}

function PromptTemplatePickerDialog({
  open,
  onOpenChange,
  title,
  description,
  includeCustomPrompts,
  includeSystemPrompts,
  enableAiGeneration,
  onSelect,
}: PromptTemplatePickerDialogProps) {
  const { toast } = useToast();
  const [mode, setMode] = useState<PickerMode>("templates");
  const [options, setOptions] = useState<Array<PromptTemplateOption>>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState(ALL_CATEGORIES);
  const [tag, setTag] = useState(ALL_TAGS);
  const [intent, setIntent] = useState("");
  const [generating, setGenerating] = useState(false);
  const [generated, setGenerated] = useState<PromptTemplateOption | null>(null);

  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      includeCustomPrompts ? configClient.getCustomPrompts() : Promise.resolve([]),
      includeSystemPrompts ? configClient.getSystemPrompts() : Promise.resolve([]),
    ])
      .then(([customPrompts, systemPrompts]) => {
        if (cancelled) {
          return;
        }
        setOptions(
          buildPromptTemplateOptions(customPrompts ?? [], systemPrompts ?? [], {
            includeCustom: includeCustomPrompts,
            includeSystem: includeSystemPrompts,
          }),
        );
        setLoading(false);
      })
      .catch((error: unknown) => {
        if (cancelled) {
          return;
        }
        setOptions([]);
        setLoadError(error instanceof Error ? error.message : String(error));
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [includeCustomPrompts, includeSystemPrompts]);

  const close = (nextOpen: boolean) => {
    onOpenChange(nextOpen);
  };

  const categories = collectPromptTemplateCategories(options);
  const tags = collectPromptTemplateTags(options);
  const hasUncategorized = options.some((option) => option.source === "custom" && !option.category);
  const effectiveCategory =
    category === ALL_CATEGORIES ||
    (category === UNCATEGORIZED_CATEGORY && hasUncategorized) ||
    categories.includes(category)
      ? category
      : ALL_CATEGORIES;
  const effectiveTag = tag === ALL_TAGS || tags.includes(tag) ? tag : ALL_TAGS;
  const filtered = filterPromptTemplateOptions(options, {
    search,
    category: effectiveCategory,
    tag: effectiveTag,
  });
  const hasFilters = Boolean(search.trim()) || effectiveCategory !== ALL_CATEGORIES || effectiveTag !== ALL_TAGS;
  const clearFilters = () => {
    setSearch("");
    setCategory(ALL_CATEGORIES);
    setTag(ALL_TAGS);
  };

  const generate = async () => {
    const trimmed = intent.trim();
    if (!trimmed || generating) {
      return;
    }
    setGenerating(true);
    try {
      const template = await configClient.generatePromptTemplate({ intent: trimmed });
      const generatedOption: PromptTemplateOption = {
        id: "generated:current",
        name: template.name,
        description: template.description,
        content: template.content,
        tags: template.tags,
        source: "custom",
      };
      if (template.category) {
        generatedOption.category = template.category;
      }
      setGenerated(generatedOption);
    } catch (error) {
      toast({
        title: "Generation failed",
        description: error instanceof Error ? error.message : String(error),
        variant: "destructive",
      });
    }
    setGenerating(false);
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="p-0 sm:max-w-2xl">
        <div className="flex max-h-[75vh] flex-col">
          <DialogHeader className="border-b px-5 pb-4 pt-5 pr-12 text-left">
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>

          {enableAiGeneration && (
            <div className="flex items-center gap-2 border-b px-5 py-3">
              <Button
                type="button"
                size="sm"
                variant={mode === "templates" ? "secondary" : "ghost"}
                onClick={() => setMode("templates")}
              >
                <Icon icon="lucide:library-big" className="mr-1 h-3.5 w-3.5" />
                Templates
              </Button>
              <Button
                type="button"
                size="sm"
                variant={mode === "ai" ? "secondary" : "ghost"}
                onClick={() => setMode("ai")}
              >
                <Icon icon="lucide:sparkles" className="mr-1 h-3.5 w-3.5" />
                Create with AI
              </Button>
            </div>
          )}

          {mode === "templates" ? (
            <>
              <TemplateFilterBar
                search={search}
                category={effectiveCategory}
                tag={effectiveTag}
                categories={categories}
                tags={tags}
                hasUncategorized={hasUncategorized}
                hasFilters={hasFilters}
                visibleCount={filtered.length}
                totalCount={options.length}
                onSearchChange={setSearch}
                onCategoryChange={setCategory}
                onTagChange={setTag}
                onClear={clearFilters}
              />
              <div className="min-h-0 flex-1 overflow-y-auto p-2">
                {loading ? (
                  <div className="flex items-center justify-center gap-2 px-3 py-10 text-sm text-muted-foreground">
                    <Icon icon="lucide:loader-2" className="h-4 w-4 animate-spin" />
                    Loading templates…
                  </div>
                ) : loadError ? (
                  <div className="px-3 py-10 text-center text-sm text-destructive">
                    Templates could not be loaded: {loadError}
                  </div>
                ) : filtered.length === 0 ? (
                  <div className="px-3 py-10 text-center text-sm text-muted-foreground">
                    {options.length === 0
                      ? "No saved prompt templates with content yet."
                      : "No templates match these filters."}
                  </div>
                ) : (
                  filtered.map((template) => (
                    <TemplateOptionRow key={template.id} template={template} onSelect={onSelect} />
                  ))
                )}
              </div>
            </>
          ) : (
            <AiTemplatePanel
              intent={intent}
              generating={generating}
              generated={generated}
              onIntentChange={setIntent}
              onGenerate={() => void generate()}
              onUse={() => {
                if (generated) {
                  onSelect(generated);
                  close(false);
                }
              }}
            />
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

interface TemplateFilterBarProps {
  search: string;
  category: string;
  tag: string;
  categories: Array<string>;
  tags: Array<string>;
  hasUncategorized: boolean;
  hasFilters: boolean;
  visibleCount: number;
  totalCount: number;
  onSearchChange: (value: string) => void;
  onCategoryChange: (value: string) => void;
  onTagChange: (value: string) => void;
  onClear: () => void;
}

function TemplateFilterBar({
  search,
  category,
  tag,
  categories,
  tags,
  hasUncategorized,
  hasFilters,
  visibleCount,
  totalCount,
  onSearchChange,
  onCategoryChange,
  onTagChange,
  onClear,
}: TemplateFilterBarProps) {
  return (
    <div className="flex flex-wrap items-center gap-2 border-b px-5 py-3">
      <div className="relative min-w-48 flex-1">
        <Icon
          icon="lucide:search"
          className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          autoFocus
          value={search}
          placeholder="Search templates..."
          className="h-8 pl-8"
          aria-label="Search templates"
          onChange={(event) => onSearchChange(event.target.value)}
        />
      </div>
      {(categories.length > 0 || hasUncategorized) && (
        <Select value={category} onValueChange={(value) => onCategoryChange(value || ALL_CATEGORIES)}>
          <SelectTrigger className="h-8 w-40" aria-label="Filter by category">
            <SelectValue placeholder="All categories" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL_CATEGORIES}>All categories</SelectItem>
            {categories.map((item) => (
              <SelectItem key={item} value={item}>
                {item}
              </SelectItem>
            ))}
            {hasUncategorized && <SelectItem value={UNCATEGORIZED_CATEGORY}>Uncategorized</SelectItem>}
          </SelectContent>
        </Select>
      )}
      {tags.length > 0 && (
        <Select value={tag} onValueChange={(value) => onTagChange(value || ALL_TAGS)}>
          <SelectTrigger className="h-8 w-32" aria-label="Filter by tag">
            <SelectValue placeholder="All tags" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL_TAGS}>All tags</SelectItem>
            {tags.map((item) => (
              <SelectItem key={item} value={item}>
                {item}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      {hasFilters && (
        <Button type="button" variant="ghost" size="sm" className="h-8" onClick={onClear}>
          <Icon icon="lucide:x" className="mr-1 h-3.5 w-3.5" />
          Clear
        </Button>
      )}
      <span className="text-xs text-muted-foreground">
        {visibleCount} of {totalCount}
      </span>
    </div>
  );
}

function TemplateOptionRow({
  template,
  onSelect,
}: {
  template: PromptTemplateOption;
  onSelect: (template: PromptTemplateOption) => void;
}) {
  return (
    <button
      type="button"
      className="flex w-full items-start gap-3 rounded-lg px-2.5 py-2.5 text-left transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
      onClick={() => onSelect(template)}
    >
      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
        <Icon icon={template.source === "system" ? "lucide:settings" : "lucide:scroll-text"} className="h-3.5 w-3.5" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-1.5">
          <span className="truncate text-sm font-medium">{template.name}</span>
          <Badge variant="secondary" className="text-[10px]">
            {template.source === "system" ? "System" : "Custom"}
          </Badge>
          {template.category && (
            <Badge variant="outline" className="text-[10px]">
              {template.category}
            </Badge>
          )}
          {template.tags?.map((tag) => (
            <Badge key={tag} variant="outline" className="text-[10px]">
              {tag}
            </Badge>
          ))}
        </span>
        {template.description && (
          <span className="mt-0.5 block truncate text-xs text-muted-foreground">{template.description}</span>
        )}
        <span className="mt-1 block line-clamp-2 whitespace-pre-wrap text-xs text-muted-foreground">
          {template.content}
        </span>
      </span>
    </button>
  );
}

interface AiTemplatePanelProps {
  intent: string;
  generating: boolean;
  generated: PromptTemplateOption | null;
  onIntentChange: (value: string) => void;
  onGenerate: () => void;
  onUse: () => void;
}

function AiTemplatePanel({ intent, generating, generated, onIntentChange, onGenerate, onUse }: AiTemplatePanelProps) {
  return (
    <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
      <div className="space-y-2">
        <Label htmlFor="prompt-template-ai-intent" className="text-sm font-medium">
          What should this prompt do?
        </Label>
        <Textarea
          id="prompt-template-ai-intent"
          value={intent}
          className="min-h-24 w-full resize-y"
          placeholder="Describe the task and any constraints, e.g. review a pull request for bugs and style issues..."
          onChange={(event) => onIntentChange(event.target.value)}
        />
        <div className="flex items-center justify-between gap-3">
          <p className="text-xs text-muted-foreground">
            Uses your configured default model. You can edit the field afterwards.
          </p>
          <Button type="button" size="sm" disabled={!intent.trim() || generating} onClick={onGenerate}>
            <Icon
              icon={generating ? "lucide:loader-2" : "lucide:sparkles"}
              className={`mr-1 h-3.5 w-3.5 ${generating ? "animate-spin" : ""}`}
            />
            {generating ? "Generating..." : "Generate"}
          </Button>
        </div>
      </div>

      {generated && (
        <div className="space-y-3 rounded-lg border bg-muted/30 p-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-sm font-medium">{generated.name}</span>
              {generated.category && <Badge variant="secondary">{generated.category}</Badge>}
              {generated.tags?.map((tag) => (
                <Badge key={tag} variant="outline">
                  {tag}
                </Badge>
              ))}
            </div>
            {generated.description && <p className="text-xs text-muted-foreground">{generated.description}</p>}
          </div>
          <div className="max-h-56 overflow-y-auto whitespace-pre-wrap rounded-md border bg-background p-2.5 text-xs">
            {generated.content}
          </div>
          <div className="flex justify-end">
            <Button type="button" size="sm" onClick={onUse}>
              <Icon icon="lucide:check" className="mr-1 h-3.5 w-3.5" />
              Use this template
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
