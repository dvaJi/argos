import { useState } from "react";
import { Icon } from "@iconify/react";
import { Button } from "#shadcn/components/ui/button";
import { Switch } from "#shadcn/components/ui/switch";
import { hasNativeToolCapability, ModelType } from "@argos/shared/model";
import type { NewApiEndpointType } from "@argos/shared/model";
import { DEFAULT_MODEL_CONTEXT_LENGTH } from "@argos/shared/modelConfigDefaults";
import ModelConfigDialog from "./ModelConfigDialog";
const MODEL_TYPE_PILL_LABELS: Record<ModelType, string> = {
  [ModelType.Chat]: "chat",
  [ModelType.Embedding]: "embedding",
  [ModelType.Rerank]: "rerank",
  [ModelType.ImageGeneration]: "image",
  [ModelType.VideoGeneration]: "video",
  [ModelType.TTS]: "tts",
  [ModelType.Decisions]: "decisions",
};
const releaseDateFormatter = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });
const priceFormatter = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 3 });
const formatContextLength = (tokens: number): string => {
  if (tokens >= 1_000_000) {
    return `${Number((tokens / 1_000_000).toFixed(2))}M`;
  }
  if (tokens >= 1000) {
    return `${Math.round(tokens / 1000)}K`;
  }
  return String(tokens);
};
const formatPrice = (usdPerMillion: number): string => `$${priceFormatter.format(usdPerMillion)}/M`;
interface ModelMetaPart {
  short: string;
  long: string;
}
interface ModelMetaInput {
  createdAt?: number;
  contextLength?: number;
  inputPrice?: number;
  outputPrice?: number;
}
/** Release date, context window and pricing, each only when the source reported it. */
const buildModelMetaParts = ({
  createdAt,
  contextLength,
  inputPrice,
  outputPrice,
}: ModelMetaInput): Array<ModelMetaPart> => {
  const parts: Array<ModelMetaPart> = [];
  if (createdAt !== undefined && Number.isFinite(createdAt) && createdAt > 0) {
    const date = releaseDateFormatter.format(new Date(createdAt));
    parts.push({ short: date, long: `Released ${date}` });
  }
  // The store fills a missing context length with the default, which says
  // nothing about the model, so only show values that differ from it.
  if (contextLength !== undefined && contextLength > 0 && contextLength !== DEFAULT_MODEL_CONTEXT_LENGTH) {
    const context = formatContextLength(contextLength);
    parts.push({ short: `${context} ctx`, long: `${context} context` });
  }
  if (inputPrice !== undefined) {
    parts.push({ short: `${formatPrice(inputPrice)} in`, long: `${formatPrice(inputPrice)} input tokens` });
  }
  if (outputPrice !== undefined) {
    parts.push({ short: `${formatPrice(outputPrice)} out`, long: `${formatPrice(outputPrice)} output tokens` });
  }
  return parts;
};
interface ModelConfigItemProps {
  modelName: string;
  modelId: string;
  providerId: string;
  group?: string;
  enabled: boolean;
  isCustomModel?: boolean;
  vision?: boolean;
  functionCall?: boolean;
  explicitFunctionCall?: boolean;
  reasoning?: boolean;
  enableSearch?: boolean;
  isFree?: boolean;
  /** Release time (epoch ms). */
  createdAt?: number;
  contextLength?: number;
  /** USD per 1M input tokens. */
  inputPrice?: number;
  /** USD per 1M output tokens. */
  outputPrice?: number;
  type?: ModelType;
  supportedEndpointTypes?: Array<NewApiEndpointType>;
  endpointType?: NewApiEndpointType;
  changeable?: boolean;
  hideEnableToggle?: boolean;
  onEnabledChange: (enabled: boolean) => void;
  onDeleteModel: () => void;
  onConfigChanged: () => void;
}
export default function ModelConfigItem({
  modelName,
  modelId,
  providerId,
  group,
  enabled,
  isCustomModel,
  vision,
  functionCall,
  explicitFunctionCall,
  reasoning,
  enableSearch,
  isFree,
  createdAt,
  contextLength,
  inputPrice,
  outputPrice,
  type = ModelType.Chat,
  supportedEndpointTypes,
  endpointType,
  changeable = true,
  hideEnableToggle = false,
  onEnabledChange,
  onDeleteModel,
  onConfigChanged,
}: ModelConfigItemProps) {
  const [showConfigDialog, setShowConfigDialog] = useState(false);
  const showWeakAgentWarning =
    type === ModelType.Chat &&
    !hasNativeToolCapability(
      {
        endpointType,
        supportedEndpointTypes,
      },
      explicitFunctionCall,
    );
  // Free models already get a pill; $0.00 prices would only add noise.
  const metaParts = buildModelMetaParts({
    createdAt,
    contextLength,
    inputPrice: isFree ? undefined : inputPrice,
    outputPrice: isFree ? undefined : outputPrice,
  });
  return (
    <>
      <div className="flex h-8 min-h-8 flex-row items-center gap-2 overflow-hidden bg-muted/50 px-2.5 transition-colors hover:bg-accent border-b last:border-none">
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden">
          <span className={`truncate text-xs${!enabled ? " text-foreground/70" : ""}`}>{modelName}</span>
          {vision && <Icon icon="lucide:eye" className="h-3.5 w-3.5 shrink-0 text-blue-500" aria-label="Vision" />}
          {functionCall && (
            <Icon
              icon="lucide:function-square"
              className="h-3.5 w-3.5 shrink-0 text-orange-500"
              aria-label="Function calling"
            />
          )}
          {showWeakAgentWarning && (
            <Icon icon="lucide:triangle-alert" className="h-3.5 w-3.5 shrink-0 text-amber-500" />
          )}
          {reasoning && (
            <Icon icon="lucide:brain" className="h-3.5 w-3.5 shrink-0 text-purple-500" aria-label="Reasoning" />
          )}
          {enableSearch && (
            <Icon icon="lucide:globe" className="h-3.5 w-3.5 shrink-0 text-green-500" aria-label="Web search" />
          )}
          {metaParts.length > 0 && (
            <span
              className="ml-1 min-w-0 shrink-[3] truncate text-[10px] text-muted-foreground"
              title={metaParts.map((part) => part.long).join("\n")}
            >
              {metaParts.map((part) => part.short).join(" · ")}
            </span>
          )}
        </div>
        <div className="flex shrink-0 flex-row items-center gap-1.5 whitespace-nowrap">
          {isFree && (
            <span className="shrink-0 rounded-full border border-green-500/30 bg-green-500/10 px-1.5 text-[10px] leading-4 text-green-500 select-none">
              free
            </span>
          )}
          {group && group !== "default" && (
            <span className="max-w-[6rem] truncate text-xs text-muted-foreground">{group}</span>
          )}
          <span className="shrink-0 rounded-full border border-muted-foreground/20 bg-muted px-1.5 text-[10px] leading-4 text-muted-foreground select-none">
            {MODEL_TYPE_PILL_LABELS[type] ?? type}
          </span>
          {!hideEnableToggle && (
            <Switch
              key={`${providerId}:${modelId}`}
              data-testid={`provider-model-toggle-${providerId}-${modelId}`}
              size="sm"
              checked={enabled}
              onCheckedChange={onEnabledChange}
            />
          )}
          {changeable && (
            <Button
              variant="link"
              size="icon"
              className="w-6 h-6 text-xs text-normal rounded-md"
              onClick={() => setShowConfigDialog(true)}
              title="Configure model"
            >
              <Icon icon="lucide:settings" className="w-3.5 h-3.5 text-muted-foreground" />
            </Button>
          )}
          {isCustomModel && (
            <Button
              variant="link"
              size="icon"
              className="w-6 h-6 text-xs text-normal rounded-md"
              onClick={onDeleteModel}
            >
              <Icon icon="lucide:trash-2" className="w-3.5 h-3.5 text-destructive" />
            </Button>
          )}
        </div>
      </div>

      {showConfigDialog && (
        <ModelConfigDialog
          open={showConfigDialog}
          onOpenChange={setShowConfigDialog}
          modelId={modelId}
          modelName={modelName}
          providerId={providerId}
          mode="edit"
          isCustomModel={isCustomModel}
          onSaved={() => {
            onConfigChanged();
            setShowConfigDialog(false);
          }}
        />
      )}
    </>
  );
}
