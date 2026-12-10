import type { TriggerConfig, TriggerType } from "@argos/shared/triggers";
import { commandTrigger } from "./command";
import { folderTrigger } from "./folder";
import { httpTrigger } from "./http";
import { streamTrigger } from "./stream";
import type { TriggerTypeDefinition } from "./types";
import { webhookTrigger } from "./webhook";

const DEFINITIONS: Array<TriggerTypeDefinition> = [
  webhookTrigger,
  folderTrigger,
  httpTrigger,
  commandTrigger,
  streamTrigger,
];

const REGISTRY = new Map<TriggerType, TriggerTypeDefinition>(
  DEFINITIONS.map((definition) => [definition.type, definition]),
);

export function triggerDefinition(type: TriggerType): TriggerTypeDefinition {
  const definition = REGISTRY.get(type);
  if (!definition) {
    throw new Error(`Unknown trigger type: ${type}`);
  }
  return definition;
}

export function validateTriggerConfig(type: TriggerType, config: TriggerConfig): TriggerConfig {
  return triggerDefinition(type).validate(config ?? {});
}

export function listTriggerDefinitions(): Array<TriggerTypeDefinition> {
  return [...DEFINITIONS];
}
