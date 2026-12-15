import type {
  Agent,
  AgentAvatar,
  ArgosAgentConfig,
  ArgosAgentModelSelection,
} from "@argos/shared/types/agent-interface";
import type { ArgosAgentDefinition, ArgosAgentProposal } from "@argos/shared/lib/argosAgentChat";
import { isChatSelectableModelType } from "@argos/shared/model";
import type { ModelType } from "@argos/shared/model";
import { buildAgentConfigFromForm, buildAvatarFromForm, buildFormFromAgent } from "./argosAgentForm";
import type { AgentConfigForm } from "./argosAgentForm";

export const buildAgentDefinitionFromForm = (form: AgentConfigForm): ArgosAgentDefinition => ({
  name: form.name.trim(),
  description: form.description.trim(),
  enabled: form.enabled,
  avatar: buildAvatarFromForm(form),
  config: buildAgentConfigFromForm(form),
});

export const buildFormFromDefinition = (definition: ArgosAgentDefinition): AgentConfigForm => {
  const agent = {
    id: "chat-proposal",
    name: definition.name ?? "",
    type: "argos",
    enabled: definition.enabled !== false,
    description: definition.description ?? "",
    avatar: definition.avatar ?? null,
    config: definition.config ?? null,
  } as Agent;
  return buildFormFromAgent(agent);
};

export const createArgosAgentInputFromDefinition = (definition: ArgosAgentDefinition) => {
  const input: {
    name: string;
    description?: string;
    enabled: boolean;
    avatar?: AgentAvatar;
    config: ArgosAgentConfig | null;
  } = {
    name: definition.name.trim() || "New agent",
    enabled: definition.enabled !== false,
    config: definition.config ?? null,
  };
  if (definition.description?.trim()) {
    input.description = definition.description.trim();
  }
  if (definition.avatar) {
    input.avatar = definition.avatar;
  }
  return input;
};

export const resolveAgentChatModel = (
  currentConfig: ArgosAgentDefinition["config"] | null | undefined,
  groups: Array<{ providerId: string; models: Array<{ id: string; type?: string }> }>,
): ArgosAgentModelSelection | null => {
  const configured = currentConfig?.defaultModelPreset;
  if (configured?.providerId && configured?.modelId) {
    return { providerId: configured.providerId, modelId: configured.modelId };
  }
  for (const group of groups) {
    const model = group.models.find((entry) => isChatSelectableModelType(entry.type as ModelType | undefined));
    if (model) {
      return { providerId: group.providerId, modelId: model.id };
    }
  }
  return null;
};

type ChangeLineType = "same" | "add" | "remove";

export type ArgosAgentChangeLine = {
  type: ChangeLineType;
  text: string;
};

export type ArgosAgentChange = {
  id: string;
  label: string;
  before: string;
  after: string;
  lines: Array<ArgosAgentChangeLine>;
};

type ModelLabeler = (providerId: string, modelId: string) => string;

const lineDiff = (before: string, after: string): Array<ArgosAgentChangeLine> => {
  const beforeLines = before.split("\n");
  const afterLines = after.split("\n");
  if (before === after) {
    return beforeLines.map((text) => ({ type: "same", text }));
  }
  if (beforeLines.length * afterLines.length > 250_000) {
    return [
      ...beforeLines.map((text) => ({ type: "remove" as const, text })),
      ...afterLines.map((text) => ({ type: "add" as const, text })),
    ];
  }
  const rows = beforeLines.length + 1;
  const cols = afterLines.length + 1;
  const lcs = Array.from({ length: rows }, () => new Uint32Array(cols));
  for (let i = beforeLines.length - 1; i >= 0; i--) {
    for (let j = afterLines.length - 1; j >= 0; j--) {
      lcs[i]![j] =
        beforeLines[i] === afterLines[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
    }
  }
  const lines: Array<ArgosAgentChangeLine> = [];
  let i = 0;
  let j = 0;
  while (i < beforeLines.length && j < afterLines.length) {
    if (beforeLines[i] === afterLines[j]) {
      lines.push({ type: "same", text: beforeLines[i]! });
      i++;
      j++;
    } else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) {
      lines.push({ type: "remove", text: beforeLines[i]! });
      i++;
    } else {
      lines.push({ type: "add", text: afterLines[j]! });
      j++;
    }
  }
  while (i < beforeLines.length) {
    lines.push({ type: "remove", text: beforeLines[i]! });
    i++;
  }
  while (j < afterLines.length) {
    lines.push({ type: "add", text: afterLines[j]! });
    j++;
  }
  return lines;
};

const formatModelSelection = (
  form: AgentConfigForm,
  providerKey: keyof AgentConfigForm,
  modelKey: keyof AgentConfigForm,
  getModelLabel?: ModelLabeler,
) => {
  const providerId = String(form[providerKey] ?? "").trim();
  const modelId = String(form[modelKey] ?? "").trim();
  if (!providerId || !modelId) {
    return "App default";
  }
  const label = getModelLabel?.(providerId, modelId)?.trim();
  const raw = `${providerId}/${modelId}`;
  return label && label !== modelId && label !== raw ? `${label} (${raw})` : raw;
};

const formatList = (values?: Array<string> | null, emptyLabel = "None") => {
  if (!values || values.length === 0) {
    return emptyLabel;
  }
  return [...values].sort().join("\n");
};

const formatMcpSelection = (form: AgentConfigForm) => {
  if (form.enabledMcpServerIds === undefined) {
    return "All MCP servers allowed";
  }
  if (form.enabledMcpServerIds.length === 0) {
    return "No MCP servers allowed";
  }
  return [...form.enabledMcpServerIds].sort().join("\n");
};

const formatSubagents = (form: AgentConfigForm) => {
  if (form.subagents.length === 0) {
    return "None";
  }
  return form.subagents
    .map((slot) => {
      const target = slot.targetType === "agent" ? `agent:${slot.targetAgentId ?? ""}` : "self";
      return `${slot.displayName} [${target}] — ${slot.description}`;
    })
    .join("\n");
};

const formatAvatar = (form: AgentConfigForm) => {
  const avatar = buildAvatarFromForm(form);
  if (avatar.kind === "monogram") {
    return `Monogram: ${avatar.text}\nBackground: ${avatar.backgroundColor ?? "default"}`;
  }
  return `Icon: ${avatar.icon}\nLight color: ${avatar.lightColor ?? "default"}\nDark color: ${avatar.darkColor ?? "default"}`;
};

const formatBoolean = (value: boolean) => (value ? "Yes" : "No");

type DiffField = {
  id: keyof AgentConfigForm | string;
  label: string;
  format: (form: AgentConfigForm, getModelLabel?: ModelLabeler) => string;
};

const DIFF_FIELDS: Array<DiffField> = [
  { id: "name", label: "Name", format: (form) => form.name.trim() || "(empty)" },
  { id: "description", label: "Description", format: (form) => form.description.trim() || "(empty)" },
  { id: "enabled", label: "Enabled", format: (form) => formatBoolean(form.enabled) },
  { id: "avatar", label: "Avatar", format: (form) => formatAvatar(form) },
  {
    id: "defaultModel",
    label: "Chat model",
    format: (form, labeler) => formatModelSelection(form, "defaultModelProviderId", "defaultModelId", labeler),
  },
  {
    id: "assistantModel",
    label: "Search assistant model",
    format: (form, labeler) => formatModelSelection(form, "assistantModelProviderId", "assistantModelId", labeler),
  },
  {
    id: "visionModel",
    label: "Vision model",
    format: (form, labeler) => formatModelSelection(form, "visionModelProviderId", "visionModelId", labeler),
  },
  {
    id: "imageGenerationModel",
    label: "Image generation model",
    format: (form, labeler) =>
      formatModelSelection(form, "imageGenerationModelProviderId", "imageGenerationModelId", labeler),
  },
  { id: "systemPrompt", label: "System prompt", format: (form) => form.systemPrompt || "(empty)" },
  { id: "defaultProjectPath", label: "Default project folder", format: (form) => form.defaultProjectPath || "None" },
  {
    id: "permissionMode",
    label: "Permission mode",
    format: (form) => (form.permissionMode === "default" ? "Supervised" : "Full access"),
  },
  {
    id: "permissionAutoApproval",
    label: "Auto-approve routine requests",
    format: (form) => formatBoolean(form.permissionAutoApproval),
  },
  {
    id: "decisionModel",
    label: "Decision model",
    format: (form, labeler) => formatModelSelection(form, "decisionModelProviderId", "decisionModelModelId", labeler),
  },
  {
    id: "autoCompactionEnabled",
    label: "Context compaction",
    format: (form) => formatBoolean(form.autoCompactionEnabled),
  },
  {
    id: "autoCompactionTriggerThreshold",
    label: "Compact at (% of context)",
    format: (form) => `${form.autoCompactionTriggerThreshold}%`,
  },
  {
    id: "autoCompactionRetainRecentPairs",
    label: "Keep recent exchanges",
    format: (form) => `${form.autoCompactionRetainRecentPairs} pairs`,
  },
  {
    id: "disabledAgentTools",
    label: "Disabled tools",
    format: (form) => formatList(form.disabledAgentTools),
  },
  {
    id: "enabledMcpServerIds",
    label: "MCP server access",
    format: (form) => formatMcpSelection(form),
  },
  {
    id: "orchestrationEnabled",
    label: "Orchestration",
    format: (form) => formatBoolean(form.orchestrationEnabled),
  },
  {
    id: "subagentEnabled",
    label: "Subagents enabled",
    format: (form) => formatBoolean(form.subagentEnabled),
  },
  { id: "subagents", label: "Subagents", format: (form) => formatSubagents(form) },
  { id: "memoryEnabled", label: "Long-term memory", format: (form) => formatBoolean(form.memoryEnabled) },
  {
    id: "memoryEmbedding",
    label: "Memory embedding model",
    format: (form, labeler) =>
      formatModelSelection(form, "memoryEmbeddingProviderId", "memoryEmbeddingModelId", labeler),
  },
  {
    id: "memoryExtraction",
    label: "Memory extraction model",
    format: (form, labeler) =>
      formatModelSelection(form, "memoryExtractionProviderId", "memoryExtractionModelId", labeler),
  },
];

export const computeAgentProposalChanges = (
  before: AgentConfigForm,
  after: AgentConfigForm,
  getModelLabel?: ModelLabeler,
): Array<ArgosAgentChange> =>
  DIFF_FIELDS.flatMap((field) => {
    const beforeText = field.format(before, getModelLabel);
    const afterText = field.format(after, getModelLabel);
    if (beforeText === afterText) {
      return [];
    }
    return [
      {
        id: field.id,
        label: field.label,
        before: beforeText,
        after: afterText,
        lines: lineDiff(beforeText, afterText),
      },
    ];
  });

export const proposalChanges = (
  before: AgentConfigForm,
  proposal: ArgosAgentProposal,
  getModelLabel?: ModelLabeler,
): Array<ArgosAgentChange> =>
  computeAgentProposalChanges(before, buildFormFromDefinition(proposal.definition), getModelLabel);
