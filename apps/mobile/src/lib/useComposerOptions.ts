import { useCallback, useEffect, useState } from "react";
import type { ModelRef } from "./agents";
import type { ArgosClient } from "./argos";
import { fetchAcpOptions, setAcpOption, sortAcpOptions } from "./models";
import type { AcpOption } from "./models";
import { activeEffort, fetchModelTraits, fetchSessionEffort, setSessionEffort } from "./reasoning";
import type { Effort, ModelTraits } from "./reasoning";

/**
 * An Argos chat's reasoning effort, and its model's name. `model` is null for ACP agents and while unknown. Without a
 * session (a new chat) the pick is only kept here, for `sessions.create`.
 */
export function useEffort(client: ArgosClient, sessionId: string | null, model: ModelRef | null) {
  const providerId = model?.providerId ?? null;
  const modelId = model?.modelId ?? null;
  const key = `${providerId}\u0000${modelId}`;
  const [traitsFor, setTraitsFor] = useState<{ key: string; traits: ModelTraits } | null>(null);
  const [picked, setPicked] = useState<Effort | null>(null);

  useEffect(() => {
    if (!providerId || !modelId) {
      return;
    }
    let cancelled = false;
    fetchModelTraits(client, { providerId, modelId })
      .then((traits) => {
        if (!cancelled) {
          setTraitsFor({ key, traits });
        }
      })
      .catch((error: unknown) => console.warn("[chat] fetchModelTraits failed", error));
    return () => {
      cancelled = true;
    };
  }, [client, providerId, modelId, key]);

  const known = model !== null;
  useEffect(() => {
    if (!sessionId || !known) {
      return;
    }
    let cancelled = false;
    fetchSessionEffort(client, sessionId)
      .then((effort) => {
        if (!cancelled) {
          setPicked(effort);
        }
      })
      .catch((error: unknown) => console.warn("[chat] fetchSessionEffort failed", error));
    return () => {
      cancelled = true;
    };
  }, [client, sessionId, known]);

  const change = useCallback(
    async (effort: Effort) => {
      const previous = picked;
      setPicked(effort);
      if (sessionId) {
        try {
          await setSessionEffort(client, sessionId, effort);
        } catch (error) {
          setPicked(previous);
          throw error;
        }
      }
    },
    [client, sessionId, picked],
  );

  const traits = model && traitsFor?.key === key ? traitsFor.traits : null;
  const levels = traits?.levels ?? null;
  return {
    modelName: traits?.name ?? null,
    levels,
    active: levels ? activeEffort(levels, picked) : null,
    /** The pick, when this model takes it. */
    picked: picked && levels?.levels.includes(picked) ? picked : null,
    change,
  };
}

/**
 * The options an ACP agent reports for its session (model, reasoning, mode, …), read between
 * turns: they exist once the session runs, and a turn can change them. `sessionId` is null for
 * Argos agents. Changing `refresh` reads them again.
 */
export function useAcpOptions(client: ArgosClient, sessionId: string | null, busy: boolean, refresh: unknown) {
  const [optionsFor, setOptionsFor] = useState<{ sessionId: string; options: Array<AcpOption> } | null>(null);
  useEffect(() => {
    if (!sessionId || busy) {
      return;
    }
    let cancelled = false;
    fetchAcpOptions(client, sessionId)
      .then((options) => {
        if (!cancelled) {
          setOptionsFor({ sessionId, options: sortAcpOptions(options) });
        }
      })
      .catch((error: unknown) => console.warn("[chat] fetchAcpOptions failed", error));
    return () => {
      cancelled = true;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- `refresh` only re-runs this read
  }, [client, sessionId, busy, refresh]);

  const change = useCallback(
    async (optionId: string, value: string | boolean) => {
      if (sessionId) {
        const options = await setAcpOption(client, sessionId, optionId, value);
        setOptionsFor({ sessionId, options: sortAcpOptions(options) });
      }
    },
    [client, sessionId],
  );
  return { options: optionsFor && optionsFor.sessionId === sessionId ? optionsFor.options : NO_OPTIONS, change };
}

const NO_OPTIONS: Array<AcpOption> = [];
