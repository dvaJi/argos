import { useState } from "react";
import { useSelector } from "@tanstack/react-store";
import { Input } from "#shadcn/components/ui/input";
import type { RENDERER_MODEL_META } from "@argos/shared/presenter";
import { matchesModelTypes, ModelType } from "@argos/shared/model";
import ModelIcon from "./icons/ModelIcon";
import { providerStore, getSortedProvidersFrom } from "#/stores/providerStore";
import { useModelStore } from "#/stores/modelStore";
import { useThemeStore } from "#/stores/theme";
import { useLanguageStore } from "#/stores/language";
import { useChatMode } from "#/components/chat-input/composables/useChatMode";
interface ModelSelectProps {
  /** Model types to offer. Defaults to chat models only. */
  type?: Array<ModelType>;
  respectChatMode?: boolean;
  excludeProviders?: Array<string>;
  visionOnly?: boolean;
  selectedProviderId?: string;
  selectedModelId?: string;
  onUpdateModel: (model: RENDERER_MODEL_META, providerId: string) => void;
}
export default function ModelSelect({
  type,
  respectChatMode = true,
  excludeProviders = [],
  visionOnly = false,
  selectedProviderId = "",
  selectedModelId = "",
  onUpdateModel,
}: ModelSelectProps) {
  const [keyword, setKeyword] = useState("");
  const modelStore = useModelStore();
  const themeStore = useThemeStore();
  const langStore = useLanguageStore();
  const chatMode = useChatMode();
  // Subscribe to the exact provider values the list is built from: name, order and
  // enable changes do not touch the model store, so a bare store read would not
  // re-render a mounted picker.
  const allProviders = useSelector(providerStore, (s) => s.providers);
  const providerOrder = useSelector(providerStore, (s) => s.providerOrder);
  const providerTimestamps = useSelector(providerStore, (s) => s.providerTimestamps);
  const sortedProviders = getSortedProvidersFrom(allProviders, providerOrder, providerTimestamps);
  const providers = (() => {
    const enabledModels = modelStore.enabledModels;
    const currentMode = chatMode.currentMode;
    const excludeSet = new Set(excludeProviders);
    const allowedTypes = type && type.length > 0 ? type : [ModelType.Chat];
    return sortedProviders
      .map((provider) => {
        if (!provider.enable || excludeSet.has(provider.id)) {
          return null;
        }
        if (respectChatMode) {
          if (currentMode === "acp agent" && provider.id !== "acp") {
            return null;
          }
          if (currentMode !== "acp agent" && provider.id === "acp") {
            return null;
          }
        }
        const enabledProvider = enabledModels.find((item) => item.providerId === provider.id);
        if (!enabledProvider || enabledProvider.models.length === 0) {
          return null;
        }
        // Pickers only offer the model types they can use; decision, media,
        // embedding and rerank models appear only when explicitly requested
        // (docs/features/decision-models).
        const filteredModels = enabledProvider.models.filter(
          (model) => matchesModelTypes(model.type, allowedTypes) && (!visionOnly || Boolean(model.vision)),
        );
        if (filteredModels.length === 0) {
          return null;
        }
        return {
          id: provider.id,
          name: provider.name,
          models: filteredModels,
        };
      })
      .filter(
        (
          provider,
        ): provider is {
          id: string;
          name: string;
          models: Array<RENDERER_MODEL_META>;
        } => provider !== null,
      );
  })();
  const filteredProviders = (() => {
    if (!keyword) {
      return providers;
    }
    const lowerKeyword = keyword.toLowerCase();
    return providers.flatMap((provider) => {
      const models = provider.models.filter((model) => model.name.toLowerCase().includes(lowerKeyword));
      return models.length > 0
        ? [
            {
              ...provider,
              models,
            },
          ]
        : [];
    });
  })();
  const isSelected = (providerId: string, modelId: string) =>
    selectedProviderId === providerId && selectedModelId === modelId;
  const handleModelSelect = (providerId: string, model: RENDERER_MODEL_META) => {
    onUpdateModel(model, providerId);
  };
  return (
    <div className="space-y-2" dir={langStore.dir}>
      <Input
        value={keyword}
        onChange={(e) => setKeyword(e.target.value)}
        className="w-full rounded-b-none border-none border-b text-sm ring-0 focus-visible:ring-0"
        placeholder="Search models..."
      />
      <div className="flex max-h-64 flex-col overflow-y-auto">
        {filteredProviders.map((provider) => (
          <div key={provider.id}>
            <div className="px-2 text-xs text-muted-foreground">{provider.name}</div>
            <div className="p-1">
              {provider.models.map((model) => (
                <button
                  type="button"
                  key={`${provider.id}-${model.id}`}
                  className={`flex w-full flex-row items-center gap-1 rounded-md p-2 text-left hover:bg-muted dark:hover:bg-accent${isSelected(provider.id, model.id) ? " bg-muted" : ""}`}
                  onClick={() => handleModelSelect(provider.id, model)}
                >
                  <ModelIcon modelId={provider.id === "acp" ? model.id : provider.id} isDark={themeStore.isDark} />
                  <span className="flex-1 truncate text-xs font-bold">{model.name}</span>
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
