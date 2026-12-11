import { useCallback, useEffect, useState } from "react";
import type { ArgosClient } from "../../lib/argos";
import type { Artifact } from "../../lib/artifacts";
import { blocksToParts, parseStoredMessage } from "../../lib/chatModel";
import type { ServerBlock, StoredMessage } from "../../lib/chatModel";
import { collectArtifacts, collectArtifactsFromParts, mergeArtifacts } from "./collectArtifacts";

/** Same newest-N window the chat restores. */
const RESTORE_LIMIT = 100;

type RestoreResult = { messages: Array<StoredMessage> };

/**
 * Loads the chat's artifacts from history and keeps them live from chat stream events.
 * A card-opened artifact (seed) paints immediately and is replaced by history/stream.
 */
export function useWorkspaceArtifacts(client: ArgosClient, sessionId: string | null, seed: Artifact | null) {
  const [artifacts, setArtifacts] = useState<Array<Artifact>>(() => (seed ? [seed] : []));
  const [loading, setLoading] = useState(Boolean(sessionId));
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!sessionId) {
      return;
    }
    try {
      const result = await client.route<RestoreResult>("sessions.restore", {
        sessionId,
        limit: RESTORE_LIMIT,
      });
      const messages = result.messages.map((record) => parseStoredMessage(record, false));
      const fetched = collectArtifacts(messages);
      setArtifacts((current) => mergeArtifacts(current, fetched));
      setError(null);
    } catch (error_) {
      setError(error_ instanceof Error ? error_.message : "Couldn't load artifacts.");
    }
    setLoading(false);
  }, [client, sessionId]);

  useEffect(() => {
    if (!sessionId) {
      return;
    }
    // Off the effect tick, like the chat list: the fetch updates state asynchronously.
    const timer = setTimeout(() => void refresh(), 0);
    return () => clearTimeout(timer);
  }, [refresh, sessionId]);

  useEffect(() => {
    if (!sessionId) {
      return;
    }
    return client.onEvent((name, payload) => {
      if (!payload || payload.sessionId !== sessionId) {
        return;
      }
      if (name === "chat.stream.updated") {
        const parts = blocksToParts((payload.blocks ?? []) as Array<ServerBlock>, true);
        const incoming = collectArtifactsFromParts(parts, Date.now());
        if (incoming.length > 0) {
          setArtifacts((current) => mergeArtifacts(current, incoming));
        }
      } else if (name === "chat.stream.completed" || name === "chat.stream.failed") {
        void refresh();
      }
    });
  }, [client, sessionId, refresh]);

  return { artifacts, loading, error, refresh };
}
