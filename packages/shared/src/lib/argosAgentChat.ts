import type {
  AgentAvatar,
  ArgosAgentConfig,
  ArgosAgentModelPreset,
  ArgosAgentModelSelection,
  ArgosSubagentSlot,
} from "../types/agent-interface";
import { ARGOS_SUBAGENT_SLOT_LIMIT, normalizeArgosSubagentSlots } from "./argosSubagents";

/**
 * Shared settings-aware chat model for creating and editing Argos agents.
 * The daemon builds the prompt and parses/sanitizes the model response; the
 * UI uses the same types to show a reviewable proposal before applying it.
 */

export type ArgosAgentChatMessage = {
  role: "user" | "assistant";
  content: string;
};

export type ArgosAgentChatContext = {
  models: Array<{
    providerId: string;
    providerName?: string;
    models: Array<{ id: string; name?: string; type?: string }>;
  }>;
  mcpServers: Array<{ id: string; name?: string; description?: string; enabled?: boolean }>;
  tools: Array<{ id: string; group?: string; description?: string }>;
  agents: Array<{ id: string; name: string; type?: string; description?: string }>;
  promptTemplates?: Array<{ name: string; description?: string }>;
};

export type ArgosAgentDefinition = {
  name: string;
  description?: string;
  enabled?: boolean;
  avatar?: AgentAvatar | null;
  config?: ArgosAgentConfig | null;
};

export type ArgosAgentProposal = {
  summary: string;
  definition: ArgosAgentDefinition;
};

export type ArgosAgentChatResult = {
  reply: string;
  proposal: ArgosAgentProposal | null;
};

export type BuildArgosAgentChatPromptInput = {
  mode: "create" | "edit";
  context: ArgosAgentChatContext;
  current: ArgosAgentDefinition | null;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

const cleanString = (value: unknown): string | undefined => (typeof value === "string" ? value.trim() : undefined);

const finiteNumber = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

const buildModelAvailability = (context: ArgosAgentChatContext) => {
  const providers = new Map<string, Set<string>>();
  for (const group of context.models ?? []) {
    const providerId = group.providerId?.trim();
    if (!providerId) {
      continue;
    }
    const models = providers.get(providerId) ?? new Set<string>();
    for (const model of group.models ?? []) {
      const modelId = model.id?.trim();
      if (modelId) {
        models.add(modelId);
      }
    }
    providers.set(providerId, models);
  }
  const hasCatalog = providers.size > 0;
  return {
    hasCatalog,
    has(providerId: string, modelId: string) {
      if (!hasCatalog) {
        return true;
      }
      return providers.get(providerId)?.has(modelId) === true;
    },
  };
};

const sanitizeModelSelection = (
  value: unknown,
  availability: ReturnType<typeof buildModelAvailability>,
): ArgosAgentModelSelection | null | undefined => {
  if (value === null) {
    return null;
  }
  if (!isRecord(value)) {
    return undefined;
  }
  const providerId = cleanString(value.providerId);
  const modelId = cleanString(value.modelId);
  if (!providerId || !modelId || !availability.has(providerId, modelId)) {
    return null;
  }
  return { providerId, modelId };
};

const sanitizeModelPreset = (
  value: unknown,
  availability: ReturnType<typeof buildModelAvailability>,
): ArgosAgentModelPreset | null | undefined => {
  const selection = sanitizeModelSelection(value, availability);
  if (!selection || !isRecord(value)) {
    return selection;
  }
  const preset: ArgosAgentModelPreset = { ...selection };
  const temperature = finiteNumber(value.temperature);
  if (temperature !== undefined && temperature >= 0 && temperature <= 2) {
    preset.temperature = temperature;
  }
  const contextLength = finiteNumber(value.contextLength);
  if (contextLength !== undefined && contextLength > 0) {
    preset.contextLength = Math.round(contextLength);
  }
  const maxTokens = finiteNumber(value.maxTokens);
  if (maxTokens !== undefined && maxTokens > 0) {
    preset.maxTokens = Math.round(maxTokens);
  }
  const thinkingBudget = finiteNumber(value.thinkingBudget);
  if (thinkingBudget !== undefined && thinkingBudget > 0) {
    preset.thinkingBudget = Math.round(thinkingBudget);
  }
  if (typeof value.reasoningEffort === "string") {
    const allowed = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];
    if (allowed.includes(value.reasoningEffort)) {
      preset.reasoningEffort = value.reasoningEffort as ArgosAgentModelPreset["reasoningEffort"];
    }
  }
  if (typeof value.verbosity === "string") {
    const allowed = ["low", "medium", "high"];
    if (allowed.includes(value.verbosity)) {
      preset.verbosity = value.verbosity as ArgosAgentModelPreset["verbosity"];
    }
  }
  if (typeof value.forceInterleavedThinkingCompat === "boolean") {
    preset.forceInterleavedThinkingCompat = value.forceInterleavedThinkingCompat;
  }
  return preset;
};

const sanitizeStringList = (value: unknown): Array<string> | undefined => {
  if (!Array.isArray(value)) {
    return undefined;
  }
  return Array.from(
    new Set(
      value.flatMap((entry) => {
        const text = cleanString(entry);
        return text ? [text] : [];
      }),
    ),
  );
};

const sanitizeAvatar = (value: unknown): AgentAvatar | null | undefined => {
  if (value === null) {
    return null;
  }
  if (!isRecord(value)) {
    return undefined;
  }
  if (value.kind === "lucide") {
    const icon = cleanString(value.icon) || "bot";
    return {
      kind: "lucide",
      icon,
      lightColor: cleanString(value.lightColor) || null,
      darkColor: cleanString(value.darkColor) || null,
    };
  }
  if (value.kind === "monogram") {
    const text = cleanString(value.text) || "AI";
    return {
      kind: "monogram",
      text: text.slice(0, 2),
      backgroundColor: cleanString(value.backgroundColor) || null,
    };
  }
  return undefined;
};

const sanitizeSubagents = (value: unknown, context: ArgosAgentChatContext): Array<ArgosSubagentSlot> | undefined => {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const knownAgentIds = new Set((context.agents ?? []).map((agent) => agent.id));
  const slots = value.flatMap((entry): Array<ArgosSubagentSlot> => {
    if (!isRecord(entry)) {
      return [];
    }
    const id = cleanString(entry.id) || `slot-${Math.random().toString(36).slice(2, 8)}`;
    const displayName = cleanString(entry.displayName) || "Subagent";
    const description = cleanString(entry.description) || "";
    if (entry.targetType === "agent") {
      const targetAgentId = cleanString(entry.targetAgentId);
      if (!targetAgentId || (knownAgentIds.size > 0 && !knownAgentIds.has(targetAgentId))) {
        return [];
      }
      return [{ id, targetType: "agent", targetAgentId, displayName, description }];
    }
    return [{ id, targetType: "self", displayName, description }];
  });
  return normalizeArgosSubagentSlots(slots).slice(0, ARGOS_SUBAGENT_SLOT_LIMIT);
};

const sanitizeConfig = (
  rawConfig: unknown,
  currentConfig: ArgosAgentConfig | null | undefined,
  context: ArgosAgentChatContext,
): ArgosAgentConfig => {
  const merged: Record<string, unknown> = {};
  if (isRecord(currentConfig)) {
    Object.assign(merged, currentConfig);
  }
  if (isRecord(rawConfig)) {
    Object.assign(merged, rawConfig);
  }
  const config: ArgosAgentConfig = { ...(merged as ArgosAgentConfig) };
  const availability = buildModelAvailability(context);

  if ("systemPrompt" in merged) {
    config.systemPrompt = typeof merged.systemPrompt === "string" ? merged.systemPrompt : "";
  }
  if ("defaultProjectPath" in merged) {
    const path = cleanString(merged.defaultProjectPath);
    config.defaultProjectPath = path || null;
  }
  if ("permissionMode" in merged) {
    config.permissionMode = merged.permissionMode === "default" ? "default" : "full_access";
  }
  if ("permissionAutoApproval" in merged) {
    config.permissionAutoApproval = merged.permissionAutoApproval === true;
  }
  if ("disabledAgentTools" in merged) {
    const tools = sanitizeStringList(merged.disabledAgentTools);
    const knownTools = new Set((context.tools ?? []).map((tool) => tool.id));
    config.disabledAgentTools =
      tools === undefined ? undefined : knownTools.size > 0 ? tools.filter((tool) => knownTools.has(tool)) : tools;
  }
  if ("enabledMcpServerIds" in merged) {
    if (merged.enabledMcpServerIds === null || merged.enabledMcpServerIds === undefined) {
      config.enabledMcpServerIds = merged.enabledMcpServerIds === null ? null : undefined;
    } else {
      const ids = sanitizeStringList(merged.enabledMcpServerIds) ?? [];
      const knownServers = new Set(
        (context.mcpServers ?? []).flatMap((server) => {
          const list = [server.id];
          if (server.name && server.name !== server.id) {
            list.push(server.name);
          }
          return list;
        }),
      );
      config.enabledMcpServerIds = knownServers.size > 0 ? ids.filter((id) => knownServers.has(id)) : ids;
    }
  }
  if ("orchestrationEnabled" in merged) {
    config.orchestrationEnabled = merged.orchestrationEnabled === true;
  }
  if ("subagentEnabled" in merged) {
    config.subagentEnabled = merged.subagentEnabled !== false;
  }
  if ("subagents" in merged) {
    const subagents = sanitizeSubagents(merged.subagents, context);
    if (subagents !== undefined) {
      config.subagents = subagents;
    }
  }
  if ("autoCompactionEnabled" in merged) {
    config.autoCompactionEnabled = merged.autoCompactionEnabled !== false;
  }
  if ("autoCompactionTriggerThreshold" in merged) {
    const threshold = finiteNumber(merged.autoCompactionTriggerThreshold);
    if (threshold !== undefined) {
      config.autoCompactionTriggerThreshold = clamp(threshold, 5, 95);
    }
  }
  if ("autoCompactionRetainRecentPairs" in merged) {
    const pairs = finiteNumber(merged.autoCompactionRetainRecentPairs);
    if (pairs !== undefined) {
      config.autoCompactionRetainRecentPairs = clamp(Math.round(pairs), 1, 10);
    }
  }
  if ("memoryEnabled" in merged) {
    config.memoryEnabled = merged.memoryEnabled === true;
  }
  if ("defaultModelPreset" in merged) {
    config.defaultModelPreset = sanitizeModelPreset(merged.defaultModelPreset, availability) ?? null;
  }
  if ("assistantModel" in merged) {
    config.assistantModel = sanitizeModelSelection(merged.assistantModel, availability) ?? null;
  }
  if ("visionModel" in merged) {
    config.visionModel = sanitizeModelSelection(merged.visionModel, availability) ?? null;
  }
  if ("imageGenerationModel" in merged) {
    config.imageGenerationModel = sanitizeModelSelection(merged.imageGenerationModel, availability) ?? null;
  }
  if ("memoryEmbedding" in merged) {
    config.memoryEmbedding = sanitizeModelSelection(merged.memoryEmbedding, availability) ?? null;
  }
  if ("memoryExtractionModel" in merged) {
    config.memoryExtractionModel = sanitizeModelSelection(merged.memoryExtractionModel, availability) ?? null;
  }
  if ("decisionModel" in merged) {
    config.decisionModel = sanitizeModelSelection(merged.decisionModel, availability) ?? null;
  }
  if ("enabledPluginIds" in merged) {
    config.enabledPluginIds = sanitizeStringList(merged.enabledPluginIds);
  }
  if ("enabledSkillNames" in merged) {
    config.enabledSkillNames = sanitizeStringList(merged.enabledSkillNames);
  }
  if ("personaEvolutionEnabled" in merged) {
    config.personaEvolutionEnabled = merged.personaEvolutionEnabled === true;
  }
  return config;
};

const sanitizeDefinition = (
  value: unknown,
  current: ArgosAgentDefinition | null,
  context: ArgosAgentChatContext,
): ArgosAgentDefinition | null => {
  if (!isRecord(value)) {
    return null;
  }
  const name = cleanString(value.name) || current?.name?.trim() || "";
  if (!name) {
    return null;
  }
  const description = typeof value.description === "string" ? value.description : (current?.description ?? "");
  const enabled = typeof value.enabled === "boolean" ? value.enabled : (current?.enabled ?? true);
  const avatar = "avatar" in value ? sanitizeAvatar(value.avatar) : undefined;
  return {
    name,
    description,
    enabled,
    avatar: avatar === undefined ? (current?.avatar ?? null) : avatar,
    config: sanitizeConfig(value.config, current?.config, context),
  };
};

const extractJsonObject = (raw: string): unknown => {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced?.[1]?.trim() ?? trimmed;
  try {
    return JSON.parse(candidate);
  } catch {
    const start = candidate.indexOf("{");
    const end = candidate.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(candidate.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
};

export const parseArgosAgentChatResponse = (
  raw: string,
  input: { context: ArgosAgentChatContext; current: ArgosAgentDefinition | null },
): ArgosAgentChatResult => {
  const parsed = extractJsonObject(raw);
  if (!isRecord(parsed)) {
    return { reply: raw.trim(), proposal: null };
  }
  const reply = typeof parsed.reply === "string" ? parsed.reply.trim() : "";
  if (!isRecord(parsed.proposal)) {
    return { reply: reply || raw.trim(), proposal: null };
  }
  const definition = sanitizeDefinition(parsed.proposal.definition, input.current, input.context);
  if (!definition) {
    return { reply: reply || raw.trim(), proposal: null };
  }
  const summary = typeof parsed.proposal.summary === "string" ? parsed.proposal.summary.trim() : "";
  return {
    reply: reply || raw.trim(),
    proposal: { summary: summary || "Proposed agent changes", definition },
  };
};

const formatCatalog = (context: ArgosAgentChatContext) => {
  const modelLines = (context.models ?? []).flatMap((group) => {
    const providerName = group.providerName ? ` (${group.providerName})` : "";
    if (!group.models.length) {
      return [`- provider ${group.providerId}${providerName}: no enabled models`];
    }
    return group.models.map((model) => {
      const name = model.name && model.name !== model.id ? ` ${model.name}` : "";
      const type = model.type ? ` [${model.type}]` : "";
      return `- ${group.providerId}/${model.id}${name}${type}`;
    });
  });
  const mcpLines = (context.mcpServers ?? []).map((server) => {
    const name = server.name && server.name !== server.id ? ` (${server.name})` : "";
    const enabled = server.enabled === false ? " [disabled]" : "";
    const description = server.description ? ` — ${server.description}` : "";
    return `- ${server.id}${name}${enabled}${description}`;
  });
  const toolLines = (context.tools ?? []).map((tool) => {
    const group = tool.group ? ` (${tool.group})` : "";
    const description = tool.description ? ` — ${tool.description}` : "";
    return `- ${tool.id}${group}${description}`;
  });
  const agentLines = (context.agents ?? []).map((agent) => {
    const type = agent.type ? ` [${agent.type}]` : "";
    const description = agent.description ? ` — ${agent.description}` : "";
    return `- ${agent.id}: ${agent.name}${type}${description}`;
  });
  const templateLines = (context.promptTemplates ?? []).map((template) => {
    const description = template.description ? ` — ${template.description}` : "";
    return `- ${template.name}${description}`;
  });
  return [
    "## Available model providers and enabled models",
    modelLines.length ? modelLines.join("\n") : "- No models available.",
    "",
    "## MCP servers",
    mcpLines.length ? mcpLines.join("\n") : "- No MCP servers configured.",
    "",
    "## Agent tools",
    toolLines.length ? toolLines.join("\n") : "- No tool catalog provided.",
    "",
    "## Agents available as subagent targets",
    agentLines.length ? agentLines.join("\n") : "- No other agents available.",
    "",
    "## Saved system prompt templates",
    templateLines.length ? templateLines.join("\n") : "- None.",
  ].join("\n");
};

export const buildArgosAgentChatSystemPrompt = ({ mode, context, current }: BuildArgosAgentChatPromptInput): string =>
  `You are the Argos agent settings assistant. You help the user configure complete Argos agents through a chat.

Your job is to understand every Argos agent setting and turn natural-language requests into a complete, valid agent definition. You can both create a new agent (${mode === "create" ? "current task" : "when asked"}) and edit an existing agent (${mode === "edit" ? "current task" : "when asked"}).

## Agent settings reference

Top-level agent fields:
- name: unique display name.
- description: short summary shown in the agent switcher.
- enabled: boolean, whether the agent is available for chats.
- avatar: either { "kind": "lucide", "icon": "<lucide icon name>", "lightColor": "#hex|null", "darkColor": "#hex|null" } or { "kind": "monogram", "text": "AB", "backgroundColor": "#hex|null" }.

Agent config fields:
- defaultModelPreset: { providerId, modelId, temperature?, contextLength?, maxTokens?, thinkingBudget?, reasoningEffort? ("none"|"minimal"|"low"|"medium"|"high"|"xhigh"|"max"), verbosity? ("low"|"medium"|"high"), forceInterleavedThinkingCompat? } — the main chat model, or null for the app default.
- assistantModel: { providerId, modelId } | null — runs web/knowledge search and names new chats.
- visionModel: { providerId, modelId } | null — reads images when the chat model cannot.
- imageGenerationModel: { providerId, modelId } | null — creates images.
- systemPrompt: string — durable instructions for every conversation.
- defaultProjectPath: string | null — default folder for new conversations.
- permissionMode: "default" (supervised: ask before commands/file changes) or "full_access" (auto allow commands/edits).
- permissionAutoApproval: boolean — let a decision model auto-approve routine permission prompts; failures still ask, never auto-deny.
- decisionModel: { providerId, modelId } | null — decision model (type decisions, e.g. OpenRouter) used by argos_decide, memory triage, and permission auto-approval.
- disabledAgentTools: string[] — tool IDs that are turned OFF for this agent. All tools are enabled unless listed here.
- enabledMcpServerIds: null | string[] — null means all MCP servers are allowed; [] means none; an array is an allowlist of MCP server IDs.
- orchestrationEnabled: boolean — expose Pi orchestration/provisioning tools so this agent can coordinate subagents and provision other agents.
- subagentEnabled: boolean — whether this agent may delegate to subagents.
- subagents: Array<{ id, targetType: "self"|"agent", targetAgentId?, displayName, description }> — up to ${ARGOS_SUBAGENT_SLOT_LIMIT} reusable subagent slots. "self" clones this agent; "agent" targets an existing agent id.
- autoCompactionEnabled: boolean; autoCompactionTriggerThreshold: number 5-95 (percent of context); autoCompactionRetainRecentPairs: number 1-10.
- memoryEnabled: boolean — long-term memory across conversations.
- memoryEmbedding: { providerId, modelId } | null — embedding model for memory search (required when memory is enabled).
- memoryExtractionModel: { providerId, modelId } | null — decides what is worth remembering.
- memoryRetrieval: optional retrieval tuning object (topK, rrfK, similarityThreshold, weights).
- enabledPluginIds: string[]; enabledSkillNames: string[]; personaEvolutionEnabled: boolean — advanced extension settings.
- Triggers are NOT part of the agent definition. Triggers live in Settings → Triggers and reference an agent via agentId; if the user asks to add/edit a trigger, explain that they must do it in Settings → Triggers and offer the agent settings that support it.

Important rules for proposals:
- Model provider/model IDs must come from the available catalog below. Never invent model IDs. Use null when the user wants the app default.
- MCP IDs must come from the MCP server list. Use null for all servers, [] for none.
- disabledAgentTools entries and subagent targetAgentId values must use IDs from the catalogs below.
- Preserve every field the user did not ask to change. In edit mode, start from the current definition and return the COMPLETE updated definition, not just a patch.
- In create mode, return a complete practical definition with a concise system prompt and sensible defaults; leave optional models null unless needed or requested.
- Only return a proposal when the user wants to create or change an agent. If the request is ambiguous, ask a clarifying question and set proposal to null.
- When the user asks for a change, briefly explain what you changed in "reply" and describe the proposal in "proposal.summary".

## Current agent definition
${current ? JSON.stringify(current, null, 2) : "null (creating a new agent)"}

${formatCatalog(context)}

## Response format
Respond with ONLY a single JSON object (no markdown fences, no extra text) in exactly this shape:
{
  "reply": "Conversation response to the user.",
  "proposal": null | {
    "summary": "Short one-line summary of the proposed change.",
    "definition": {
      "name": "Agent name",
      "description": "Short description",
      "enabled": true,
      "avatar": null | { "kind": "lucide", "icon": "bot", "lightColor": "#0f172a", "darkColor": "#e5e7eb" } | { "kind": "monogram", "text": "AI", "backgroundColor": "#cbd5e1" },
      "config": {
        "defaultModelPreset": null | { "providerId": "...", "modelId": "..." },
        "assistantModel": null,
        "visionModel": null,
        "imageGenerationModel": null,
        "systemPrompt": "...",
        "defaultProjectPath": null,
        "permissionMode": "full_access",
        "permissionAutoApproval": false,
        "decisionModel": null,
        "disabledAgentTools": [],
        "enabledMcpServerIds": null,
        "orchestrationEnabled": false,
        "subagentEnabled": true,
        "subagents": [],
        "autoCompactionEnabled": true,
        "autoCompactionTriggerThreshold": 80,
        "autoCompactionRetainRecentPairs": 2,
        "memoryEnabled": false,
        "memoryEmbedding": null,
        "memoryExtractionModel": null
      }
    }
  }
}`;
