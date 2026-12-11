import path from "node:path";
import type { SendMessageInput } from "@argos/shared/types/agent-interface";
import type { OrchestrationSendMode, OrchestrationWorktreeInput } from "./argosOrchestrationRuntime";
import type { CommandReceiptStore } from "./commandReceipts";
import type { SendOrQueueResult } from "./sessionBusy";
import { sendOrQueue } from "./sessionBusy";
import { summarizeAssistantBlocks, waitForSession } from "./orchestrationWait";

/**
 * The session half of the orchestrator tools (docs/issues/orchestrator-tools):
 * create (optionally in a worktree), send with a dispatch mode and an
 * idempotent commandId, steer, stop and wait.
 */
export interface OrchestrationSessionDeps {
  db: {
    prepare(sql: string): { get(...params: Array<unknown>): unknown; all(...params: Array<unknown>): Array<unknown> };
  };
  sessionRepository: {
    create(input: Record<string, unknown>, webContentsId: number): Promise<{ id: string; projectDir?: string | null }>;
    rename?(sessionId: string, title: string): Promise<unknown>;
    queuePendingInput?(sessionId: string, input: SendMessageInput): Promise<unknown>;
    resumePendingQueue?(sessionId: string): Promise<void>;
    findUserMessageByTag?(sessionId: string, tag: "commandId" | "pendingInputId", value: string): unknown;
    findPendingInputByCommandId?(sessionId: string, commandId: string): { id: string } | null;
  };
  providerExecutionPort: {
    sendMessage(sessionId: string, input: SendMessageInput): Promise<unknown>;
    steerActiveTurn(sessionId: string, text: string): Promise<unknown>;
    cancelGeneration(sessionId: string): Promise<unknown>;
    getActiveGeneration?(sessionId: string): unknown;
    isTurnBusy?(sessionId: string): boolean;
  };
  configPresenter: {
    getAgentType(agentId: string): Promise<"argos" | "acp" | null>;
    resolveArgosAgentConfig(
      agentId: string,
    ): Promise<{ defaultModelPreset?: { providerId?: string; modelId?: string } | null } | null | undefined>;
    getDefaultModel(): { providerId?: string; modelId?: string } | undefined;
  };
  /** Resolved lazily: the workspace presenter is built after the actions are wired. */
  workspace(): {
    isPathAllowed(path: string): boolean;
    registerWorkspace(path: string): Promise<void>;
    createGitWorktree(input: {
      workspacePath: string;
      baseBranch: string;
      fromRemote: boolean;
      branchName?: string;
    }): Promise<{ worktreePath: string; branch: string }>;
  };
  commandReceipts?: Pick<CommandReceiptStore, "run">;
  subscribe(eventName: string, handler: (payload: unknown) => void): () => void;
  isBusy(sessionId: string): boolean;
}

const ORCHESTRATION_PROVENANCE = { trust: "owner", runKind: "delegation" } as const;

function normalizeDir(dir: string): string {
  const resolved = path.resolve(dir).replace(/[\\/]+$/, "");
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

export function createOrchestrationSessionActions(deps: OrchestrationSessionDeps) {
  const resolveProviderModel = async (agentId: string): Promise<{ providerId: string; modelId: string }> => {
    const agentType = await deps.configPresenter.getAgentType(agentId);
    if (agentType === "acp") {
      return { providerId: "acp", modelId: agentId };
    }
    if (agentType !== "argos") {
      throw new Error(`Agent not found: ${agentId}`);
    }
    const config = await deps.configPresenter.resolveArgosAgentConfig(agentId);
    const fallback = deps.configPresenter.getDefaultModel();
    const providerId = config?.defaultModelPreset?.providerId?.trim() || fallback?.providerId?.trim() || "";
    const modelId = config?.defaultModelPreset?.modelId?.trim() || fallback?.modelId?.trim() || "";
    if (!providerId || !modelId) {
      throw new Error(`Agent ${agentId} has no default model; set one in its settings first.`);
    }
    return { providerId, modelId };
  };

  const deliver = async (
    sessionId: string,
    text: string,
    mode: OrchestrationSendMode,
    commandId: string | undefined,
  ): Promise<SendOrQueueResult | { mode: "steered" }> => {
    const input: SendMessageInput = {
      text,
      provenance: ORCHESTRATION_PROVENANCE,
      ...(commandId && { delivery: { commandId } }),
    };
    if (mode === "steer") {
      await deps.providerExecutionPort.steerActiveTurn(sessionId, text);
      return { mode: "steered" };
    }
    if (mode === "queue") {
      if (!deps.sessionRepository.queuePendingInput) {
        throw new Error("Queueing is not available.");
      }
      const item = (await deps.sessionRepository.queuePendingInput(sessionId, input)) as { id?: string } | null;
      void deps.sessionRepository
        .resumePendingQueue?.(sessionId)
        .catch((error: unknown) => console.warn(`[orchestration] Drain kick failed for ${sessionId}:`, error));
      return { mode: "queued", pendingInputId: typeof item?.id === "string" ? item.id : null };
    }
    return await sendOrQueue(deps, sessionId, input);
  };

  /**
   * Worktrees widen what the workspace routes allow, so the model may only
   * branch from a repository the user already works in: a session's project
   * or an orchestration project's path.
   */
  const isKnownProjectDir = (projectDir: string): boolean => {
    const target = normalizeDir(projectDir);
    const rows = deps.db
      .prepare(
        "SELECT DISTINCT project_dir AS dir FROM daemon_sessions WHERE project_dir IS NOT NULL UNION SELECT path AS dir FROM argos_orchestration_projects WHERE path IS NOT NULL",
      )
      .all() as Array<{ dir: string }>;
    return rows.some((row) => normalizeDir(row.dir) === target);
  };

  /** A send interrupted by a crash: find what it already did from its delivery tag. */
  const recoverSend = (sessionId: string, commandId: string): SendOrQueueResult | null => {
    if (deps.sessionRepository.findUserMessageByTag?.(sessionId, "commandId", commandId)) {
      return { mode: "started" };
    }
    const queued = deps.sessionRepository.findPendingInputByCommandId?.(sessionId, commandId);
    return queued ? { mode: "queued", pendingInputId: queued.id } : null;
  };

  return {
    async create(input: {
      agentId: string;
      projectDir?: string;
      title?: string;
      worktree?: OrchestrationWorktreeInput;
    }) {
      const { providerId, modelId } = await resolveProviderModel(input.agentId);
      let projectDir = input.projectDir ?? null;
      let worktree: { path: string; branch: string } | undefined;
      if (input.worktree) {
        if (!projectDir) {
          throw new Error("A worktree needs projectDir: the git repository to branch from.");
        }
        const workspace = deps.workspace();
        if (!workspace.isPathAllowed(projectDir) && !isKnownProjectDir(projectDir)) {
          throw new Error(
            `${projectDir} is not a known project: open it in Argos first, or use the path of an existing session or orchestration project.`,
          );
        }
        await workspace.registerWorkspace(projectDir);
        const created = await workspace.createGitWorktree({
          workspacePath: projectDir,
          baseBranch: input.worktree.baseBranch,
          fromRemote: input.worktree.fromRemote ?? false,
          ...(input.worktree.branchName && { branchName: input.worktree.branchName }),
        });
        worktree = { path: created.worktreePath, branch: created.branch };
        projectDir = created.worktreePath;
      }
      const session = await deps.sessionRepository.create(
        {
          agentId: input.agentId,
          message: "",
          ...(projectDir && { projectDir }),
          providerId,
          modelId,
        },
        -1,
      );
      if (input.title) {
        await deps.sessionRepository.rename?.(session.id, input.title);
      }
      return { sessionId: session.id, projectDir, ...(worktree && { worktree }) };
    },

    async send(sessionId: string, input: { text: string; mode: OrchestrationSendMode; commandId?: string }) {
      const { text, mode, commandId } = input;
      if (!commandId || !deps.commandReceipts || mode === "steer") {
        return await deliver(sessionId, text, mode, commandId);
      }
      return await deps.commandReceipts.run(
        { commandId, sessionId, route: "orchestration.sendMessage" },
        () => deliver(sessionId, text, mode, commandId),
        async () => recoverSend(sessionId, commandId),
      );
    },

    async steer(sessionId: string, text: string) {
      await deps.providerExecutionPort.steerActiveTurn(sessionId, text);
    },

    async stop(sessionId: string) {
      await deps.providerExecutionPort.cancelGeneration(sessionId);
    },

    wait(sessionId: string, options: { timeoutMs?: number; signal?: AbortSignal }) {
      return waitForSession(
        {
          subscribe: deps.subscribe,
          isBusy: deps.isBusy,
          getGenerationStatus: (id) =>
            (
              deps.db.prepare("SELECT generation_status AS status FROM daemon_sessions WHERE id = ?").get(id) as
                | { status: string }
                | undefined
            )?.status ?? null,
          pendingInputCount: (id) =>
            (
              deps.db
                .prepare(
                  "SELECT COUNT(*) AS count FROM daemon_pending_inputs WHERE session_id = ? AND state != 'claimed'",
                )
                .get(id) as { count: number } | undefined
            )?.count ?? 0,
          lastAssistant: (id) => {
            const row = deps.db
              .prepare(
                "SELECT content FROM daemon_messages WHERE session_id = ? AND role = 'assistant' ORDER BY created_at DESC, rowid DESC LIMIT 1",
              )
              .get(id) as { content: string } | undefined;
            return row ? summarizeAssistantBlocks(row.content) : null;
          },
        },
        sessionId,
        options,
      );
    },
  };
}
