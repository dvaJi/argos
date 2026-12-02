import type { MessageMetadata } from "@argos/shared/types/agent-interface";
import type { ProviderModel, ProviderModelCost } from "@argos/shared/types/model-db";
import { resolveCostForContext } from "@argos/shared/types/model-db";
import { providerDbLoader } from "./configPresenter/providerDbLoader";

export type UsageStatsSource = "backfill" | "live";

export interface UsageStatsRecordInput {
  messageId: string;
  sessionId: string;
  usageDate: string;
  providerId: string;
  modelId: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cachedInputTokens: number;
  cacheWriteInputTokens: number;
  estimatedCostUsd: number | null;
  source: UsageStatsSource;
  createdAt: number;
  updatedAt: number;
}

function toFiniteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function toNonNegativeInteger(value: unknown): number | undefined {
  const normalized = toFiniteNumber(value);
  if (normalized === undefined) {
    return undefined;
  }
  return Math.max(0, Math.round(normalized));
}

function normalizeTextId(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const normalized = value.trim();
  return normalized.length > 0 ? normalized : undefined;
}

function getCostNumber(cost: ProviderModelCost | undefined, key: string): number | undefined {
  const raw = cost?.[key];
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return raw;
  }
  if (typeof raw === "string") {
    const parsed = Number(raw);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return undefined;
}

function resolvePricedModel(providerId: string, modelId: string): ProviderModel | undefined {
  return providerDbLoader.getModel(providerId, modelId) ?? providerDbLoader.getModel("aihubmix", modelId);
}

function hasUsageNumbers(metadata: MessageMetadata): boolean {
  return (
    toFiniteNumber(metadata.totalTokens) !== undefined ||
    toFiniteNumber(metadata.inputTokens) !== undefined ||
    toFiniteNumber(metadata.outputTokens) !== undefined
  );
}

export function normalizeUsageCounts(metadata: MessageMetadata): {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cachedInputTokens: number;
  cacheWriteInputTokens: number;
} {
  const inputTokens = toNonNegativeInteger(metadata.inputTokens) ?? 0;
  const outputTokens = toNonNegativeInteger(metadata.outputTokens) ?? 0;
  const totalTokens = toNonNegativeInteger(metadata.totalTokens) ?? inputTokens + outputTokens;
  const rawCached = toNonNegativeInteger(metadata.cachedInputTokens) ?? 0;
  const rawCacheWrite = toNonNegativeInteger(metadata.cacheWriteInputTokens) ?? 0;
  const cappedCachedInputTokens = inputTokens > 0 ? Math.min(rawCached, inputTokens) : rawCached;
  const remainingInputTokens = Math.max(inputTokens - cappedCachedInputTokens, 0);
  const cacheWriteInputTokens = inputTokens > 0 ? Math.min(rawCacheWrite, remainingInputTokens) : rawCacheWrite;

  return {
    inputTokens,
    outputTokens,
    totalTokens,
    cachedInputTokens: cappedCachedInputTokens,
    cacheWriteInputTokens,
  };
}

function getLocalDateKey(timestamp: number): string {
  const date = new Date(timestamp);
  const year = date.getFullYear();
  const month = `${date.getMonth() + 1}`.padStart(2, "0");
  const day = `${date.getDate()}`.padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function estimateUsageCostUsd(params: {
  providerId: string;
  modelId: string;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  cacheWriteInputTokens: number;
}): number | null {
  const model = resolvePricedModel(params.providerId, params.modelId);
  // Long-context tiered pricing: the prompt size selects the applicable rates
  // (docs/features/tiered-cost-estimation).
  const effectiveCost = resolveCostForContext(model?.cost, params.inputTokens);
  const inputRate = getCostNumber(effectiveCost, "input");
  const outputRate = getCostNumber(effectiveCost, "output");

  if (inputRate === undefined || outputRate === undefined) {
    return null;
  }

  const cacheReadRate = getCostNumber(effectiveCost, "cache_read");
  const cacheWriteRate = getCostNumber(effectiveCost, "cache_write");
  const uncachedInput = Math.max(params.inputTokens - params.cachedInputTokens - params.cacheWriteInputTokens, 0);

  return (
    (uncachedInput * inputRate +
      params.outputTokens * outputRate +
      params.cachedInputTokens * (cacheReadRate ?? inputRate) +
      params.cacheWriteInputTokens * (cacheWriteRate ?? inputRate)) /
    1_000_000
  );
}

export function buildUsageStatsRecord(params: {
  messageId: string;
  sessionId: string;
  createdAt: number;
  updatedAt: number;
  providerId: string;
  modelId: string;
  metadata: MessageMetadata;
  source: UsageStatsSource;
}): UsageStatsRecordInput | null {
  if (!hasUsageNumbers(params.metadata)) {
    return null;
  }

  const usage = normalizeUsageCounts(params.metadata);
  const providerId = normalizeTextId(params.providerId);
  const modelId = normalizeTextId(params.modelId);

  if (!providerId || !modelId) {
    return null;
  }

  return {
    messageId: params.messageId,
    sessionId: params.sessionId,
    usageDate: getLocalDateKey(params.createdAt),
    providerId,
    modelId,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    totalTokens: usage.totalTokens,
    cachedInputTokens: usage.cachedInputTokens,
    cacheWriteInputTokens: usage.cacheWriteInputTokens,
    estimatedCostUsd: estimateUsageCostUsd({
      providerId,
      modelId,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      cachedInputTokens: usage.cachedInputTokens,
      cacheWriteInputTokens: usage.cacheWriteInputTokens,
    }),
    source: params.source,
    createdAt: params.createdAt,
    updatedAt: params.updatedAt,
  };
}
