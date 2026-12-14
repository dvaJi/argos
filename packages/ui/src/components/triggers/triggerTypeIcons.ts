import type { TriggerType } from "@argos/shared/triggers";

export const TRIGGER_TYPE_ICONS: Record<TriggerType, string> = {
  webhook: "lucide:webhook",
  folder: "lucide:folder-search",
  http: "lucide:globe",
  command: "lucide:terminal",
  stream: "lucide:radio",
};
