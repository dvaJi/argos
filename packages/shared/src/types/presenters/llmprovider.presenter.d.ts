import type { ShowResponse } from "ollama";
import type { ChatMessage } from "../core/chat-message";
import type { ModelType } from "../../model";
import type { NewApiEndpointType } from "@argos/shared/model";
import type { ImageGenerationOptions } from "../../imageGenerationSettings";
import type { VideoGenerationOptions } from "../../videoGenerationSettings";

/**
 * LLM Provider Presenter Interface
 * Handles LLM provider management, model operations, and stream completions
 */

export type RENDERER_MODEL_META = {
  id: string;
  name: string;
  group: string;
  providerId: string;
  enabled?: boolean;
  isCustom?: boolean;
  vision?: boolean;
  functionCall?: boolean;
  explicitFunctionCall?: boolean;
  reasoning?: boolean;
  enableSearch?: boolean;
  type?: ModelType;
  contextLength?: number;
  maxTokens?: number;
  description?: string;
  supportedEndpointTypes?: Array<NewApiEndpointType>;
  endpointType?: NewApiEndpointType;
  ownedBy?: string;
  isFree?: boolean;
  /** Model creation/release time (epoch ms) when the source reports one. */
  createdAt?: number;
  /** USD per 1M input tokens when the source reports pricing. */
  inputPrice?: number;
  /** USD per 1M output tokens when the source reports pricing. */
  outputPrice?: number;
};

export type MODEL_META = {
  id: string;
  name: string;
  group: string;
  providerId: string;
  enabled?: boolean;
  isCustom?: boolean;
  vision?: boolean;
  functionCall?: boolean;
  reasoning?: boolean;
  enableSearch?: boolean;
  type?: ModelType;
  contextLength?: number;
  maxTokens?: number;
  description?: string;
  supportedEndpointTypes?: Array<NewApiEndpointType>;
  endpointType?: NewApiEndpointType;
  ownedBy?: string;
  isFree?: boolean;
  /** Model creation/release time (epoch ms) when the source reports one. */
  createdAt?: number;
  /** USD per 1M input tokens when the source reports pricing. */
  inputPrice?: number;
  /** USD per 1M output tokens when the source reports pricing. */
  outputPrice?: number;
  // Arbitrary sampling parameters passed through to OpenAI-compatible request bodies (Pi runtime).
  samplingParams?: Record<string, unknown>;
};

export type LLM_PROVIDER = {
  id: string;
  capabilityProviderId?: string;
  name: string;
  apiType: string;
  apiKey: string;
  copilotClientId?: string;
  baseUrl: string;
  models?: Array<MODEL_META>;
  /** When `models` was last fetched from the provider (epoch ms). */
  modelsFetchedAt?: number;
  /** MODEL_LIST_SCHEMA_VERSION of the fetch that produced `models`. */
  modelsSchemaVersion?: number;
  customModels?: Array<MODEL_META>;
  enable: boolean;
  enabledModels?: Array<string>;
  disabledModels?: Array<string>;
  custom?: boolean;
  oauthToken?: string;
  websites?: {
    official: string;
    apiKey: string;
    name?: string;
    icon?: string;
    docs?: string;
    models?: string;
    defaultBaseUrl?: string;
  };
  rateLimit?: {
    enabled: boolean;
    qpsLimit: number;
  };
  rateLimitConfig?: {
    enabled: boolean;
    qpsLimit: number;
  };
};

export type LLM_PROVIDER_BASE = Omit<LLM_PROVIDER, "models" | "customModels" | "enabledModels" | "disabledModels"> & {
  models?: Array<MODEL_META>;
  /** When `models` was last fetched from the provider (epoch ms). */
  modelsFetchedAt?: number;
  /** MODEL_LIST_SCHEMA_VERSION of the fetch that produced `models`. */
  modelsSchemaVersion?: number;
  customModels?: Array<MODEL_META>;
  enabledModels?: Array<string>;
  disabledModels?: Array<string>;
  websites?: {
    official: string;
    apiKey: string;
    name?: string;
    icon?: string;
    docs?: string;
    models?: string;
    defaultBaseUrl?: string;
  };
};

export type LLM_EMBEDDING_ATTRS = {
  dimensions: number;
  normalized: boolean;
};

export type StandaloneImageGenerationResult = {
  providerId: string;
  modelId: string;
  options?: ImageGenerationOptions;
  images: Array<{ data: string; mimeType: string }>;
};

export type StandaloneVideoGenerationResult = {
  providerId: string;
  modelId: string;
  options?: VideoGenerationOptions;
  videos: Array<{ data: string; mimeType: string }>;
};

export interface KeyStatus {
  remainNum?: number;
  /** Remaining quota */
  limit_remaining?: string;
  /** Used quota */
  usage?: string;
}

export interface AwsBedrockCredential {
  accessKeyId: string;
  secretAccessKey: string;
  region?: string;
}

export type AWS_BEDROCK_PROVIDER = LLM_PROVIDER & {
  credential?: AwsBedrockCredential;
};

export type VERTEX_PROVIDER = LLM_PROVIDER & {
  projectId?: string;
  location?: string;
  accountPrivateKey?: string;
  accountClientEmail?: string;
  apiVersion?: "v1" | "v1beta1";
  endpointMode?: "standard" | "express";
};

export interface OllamaModel {
  name: string;
  model?: string;
  size: number;
  digest: string;
  modified_at: string | Date;
  details: {
    format: string;
    family: string;
    families?: Array<string>;
    parameter_size: string;
    quantization_level: string;
  };
  model_info?: {
    context_length?: number;
    embedding_length?: number;
    vision?: {
      embedding_length: number;
    };
    general?: {
      architecture?: string;
      file_type?: string;
      parameter_count?: number;
      quantization_version?: number;
    };
  };
  capabilities?: Array<string>;
}

export interface ModelScopeMcpSyncOptions {
  timeout?: number;
  retryCount?: number;
}

export interface ModelScopeMcpSyncResult {
  success: boolean;
  message: string;
  synced: number;
  imported: number;
  skipped: number;
  errors: Array<string>;
}

export type RateLimitQueueSnapshot = {
  providerId: string;
  qpsLimit: number;
  currentQps: number;
  queueLength: number;
  estimatedWaitTime: number;
};

export type AcpConfigOptionValue = {
  value: string;
  label: string;
  description?: string | null;
  groupId?: string | null;
  groupLabel?: string | null;
};

export type AcpConfigOption = {
  id: string;
  label: string;
  description?: string | null;
  type: "select" | "boolean";
  category?: string | null;
  currentValue: string | boolean;
  options?: Array<AcpConfigOptionValue>;
};

export type AcpConfigState = {
  source: "configOptions" | "legacy";
  options: Array<AcpConfigOption>;
};

export interface ILlmProviderPresenter {
  setProviders(provider: Array<LLM_PROVIDER>): void;
  getProviders(): Array<LLM_PROVIDER>;
  getProviderById(id: string): LLM_PROVIDER;
  getProviderInstance(providerId: string): unknown;
  getExistingProviderInstance(providerId: string): unknown;
  getModelList(providerId: string): Promise<Array<MODEL_META>>;
  updateModelStatus(providerId: string, modelId: string, enabled: boolean): Promise<void>;
  batchUpdateModelStatus(providerId: string, updates: Array<{ modelId: string; enabled: boolean }>): Promise<void>;
  addCustomModel(providerId: string, model: Omit<MODEL_META, "providerId" | "isCustom" | "group">): Promise<MODEL_META>;
  removeCustomModel(providerId: string, modelId: string): Promise<boolean>;
  updateCustomModel(providerId: string, modelId: string, updates: Partial<MODEL_META>): Promise<boolean>;
  getCustomModels(providerId: string): Promise<Array<MODEL_META>>;
  generateCompletion(
    providerId: string,
    messages: Array<{ role: "system" | "user" | "assistant"; content: string }>,
    modelId: string,
    temperature?: number,
    maxTokens?: number,
  ): Promise<string>;
  generateText(
    providerId: string,
    prompt: string,
    modelId: string,
    temperature?: number,
    maxTokens?: number,
  ): Promise<{ content: string }>;
  stopStream(eventId: string): Promise<void>;
  check(providerId: string, modelId?: string): Promise<{ isOk: boolean; errorMsg: string | null }>;
  getKeyStatus(providerId: string): Promise<KeyStatus | null>;
  refreshModels(providerId: string): Promise<void>;
  summaryTitles(
    messages: Array<{ role: "system" | "user" | "assistant"; content: string }>,
    providerId: string,
    modelId: string,
  ): Promise<string>;
  listOllamaModels(providerId: string): Promise<Array<OllamaModel>>;
  showOllamaModelInfo(providerId: string, modelName: string): Promise<ShowResponse>;
  listOllamaRunningModels(providerId: string): Promise<Array<OllamaModel>>;
  pullOllamaModels(providerId: string, modelName: string): Promise<boolean>;
  getEmbeddings(providerId: string, modelId: string, texts: Array<string>): Promise<Array<Array<number>>>;
  getDimensions(providerId: string, modelId: string): Promise<{ data: LLM_EMBEDDING_ATTRS; errorMsg?: string }>;
  updateProviderRateLimit(providerId: string, enabled: boolean, qpsLimit: number): void;
  getProviderRateLimitStatus(providerId: string): {
    config: { enabled: boolean; qpsLimit: number };
    currentQps: number;
    queueLength: number;
    lastRequestTime: number;
  };
  getAllProviderRateLimitStatus(): Record<
    string,
    {
      config: { enabled: boolean; qpsLimit: number };
      currentQps: number;
      queueLength: number;
      lastRequestTime: number;
    }
  >;
  executeWithRateLimit(
    providerId: string,
    options?: {
      signal?: AbortSignal;
      onQueued?: (snapshot: RateLimitQueueSnapshot) => void;
    },
  ): Promise<void>;
  syncModelScopeMcpServers(
    providerId: string,
    syncOptions?: ModelScopeMcpSyncOptions,
  ): Promise<ModelScopeMcpSyncResult>;

  generateCompletionStandalone(
    providerId: string,
    messages: Array<ChatMessage>,
    modelId: string,
    temperature?: number,
    maxTokens?: number,
    options?: { signal?: AbortSignal; swallowErrors?: boolean },
  ): Promise<string>;

  transcribeAudioStandalone(
    providerId: string,
    modelId: string,
    audioBase64: string,
    mimeType: string,
    filename?: string,
    options?: { signal?: AbortSignal },
  ): Promise<string>;

  generateImageStandalone(
    providerId: string,
    prompt: string,
    modelId: string,
    imageOptions?: ImageGenerationOptions,
    options?: { signal?: AbortSignal },
  ): Promise<StandaloneImageGenerationResult>;

  generateVideoStandalone(
    providerId: string,
    prompt: string,
    modelId: string,
    videoOptions?: VideoGenerationOptions,
    options?: { signal?: AbortSignal },
  ): Promise<StandaloneVideoGenerationResult>;

  clearAcpSession?(conversationId: string): Promise<void>;
}
