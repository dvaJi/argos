import type { ArgosBridge } from "@argos/shared-contracts/bridge";
import {
  triggersListRoute,
  triggersRemoveRoute,
  triggersRunsCancelRoute,
  triggersRunsClearQueueRoute,
  triggersRunsListRoute,
  triggersToggleRoute,
  triggersUpsertRoute,
  triggerUpsertInputSchema,
} from "@argos/shared-contracts/routes/triggers.routes";
import { triggersUpdatedEvent } from "@argos/shared-contracts/events";
import type { TriggerRunFilter, TriggerUpsertInput } from "@argos/shared/triggers";
import { getArgosBridge } from "./core";

export function createTriggersClient(bridge: ArgosBridge = getArgosBridge()) {
  async function list() {
    const result = await bridge.invoke(triggersListRoute.name, {});
    return result.triggers;
  }

  async function upsert(input: TriggerUpsertInput) {
    const parsed = triggerUpsertInputSchema.parse(input);
    const result = await bridge.invoke(triggersUpsertRoute.name, parsed);
    return result.trigger;
  }

  async function remove(id: string) {
    const result = await bridge.invoke(triggersRemoveRoute.name, { id });
    return result.removed;
  }

  async function toggle(id: string, enabled: boolean) {
    const result = await bridge.invoke(triggersToggleRoute.name, { id, enabled });
    return result.trigger;
  }

  async function listRuns(filter: TriggerRunFilter = {}) {
    return await bridge.invoke(triggersRunsListRoute.name, filter);
  }

  async function cancelRun(id: string) {
    const result = await bridge.invoke(triggersRunsCancelRoute.name, { id });
    return result.cancelled;
  }

  async function clearQueue(triggerId?: string) {
    const result = await bridge.invoke(triggersRunsClearQueueRoute.name, { triggerId });
    return result.cancelled;
  }

  /** A trigger or one of its runs changed. */
  function onUpdated(listener: () => void) {
    return bridge.on(triggersUpdatedEvent.name, listener);
  }

  return { list, upsert, remove, toggle, listRuns, cancelRun, clearQueue, onUpdated };
}
