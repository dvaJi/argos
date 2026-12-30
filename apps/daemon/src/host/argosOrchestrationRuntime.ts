import { randomUUID } from "node:crypto";
import type { MCPToolCall, MCPToolDefinition, MCPToolResponse } from "@argos/shared/types/core/mcp";

type Database = any;

export type OrchestrationSendMode = "auto" | "queue" | "steer";

export interface OrchestrationWorktreeInput {
  baseBranch: string;
  branchName?: string;
  fromRemote?: boolean;
}

type SessionActions = {
  /** `auto` starts a run or queues behind the current one; `queue` always queues; `steer` steers. */
  send(sessionId: string, input: { text: string; mode: OrchestrationSendMode; commandId?: string }): Promise<unknown>;
  steer(sessionId: string, text: string): Promise<void>;
  stop(sessionId: string): Promise<void>;
  create?(input: {
    agentId: string;
    projectDir?: string;
    title?: string;
    worktree?: OrchestrationWorktreeInput;
  }): Promise<{ sessionId: string; projectDir: string | null; worktree?: { path: string; branch: string } }>;
  wait?(sessionId: string, options: { timeoutMs?: number; signal?: AbortSignal }): Promise<unknown>;
};

/** Who is calling a tool: the orchestrator session and its signal (STOP aborts). */
export interface OrchestrationCallContext {
  signal?: AbortSignal;
}

/** Deepest delegation chain: orchestrator → child → grandchild → great-grandchild. */
export const MAX_DELEGATION_DEPTH = 3;
const TASK_STATUSES = ["todo", "in_progress", "blocked", "done", "cancelled"];
const SESSION_DRIVING_TOOLS = new Set([
  "argos_session_create",
  "argos_session_send_message",
  "argos_session_steer",
  "argos_session_stop",
  "argos_session_wait",
]);
const SESSION_SELECT =
  "SELECT id, agent_id AS agentId, title, project_dir AS projectDir, generation_status AS generationStatus, (status = 'active') AS selected, updated_at AS updatedAt FROM daemon_sessions";
const TASK_SELECT =
  "SELECT id, project_id AS projectId, title, description, status, assignee_agent_id AS assigneeAgentId, created_at AS createdAt, updated_at AS updatedAt FROM argos_orchestration_tasks";

type ProvisioningActions = {
  createAgent(input: Record<string, unknown>): Promise<unknown>;
  updateAgent(agentId: string, updates: Record<string, unknown>): Promise<unknown>;
  listMcpServers(): Promise<unknown>;
  upsertMcpServer(serverName: string, config: Record<string, unknown>): Promise<unknown>;
  setAgentMcpServers(agentId: string, serverNames: Array<string>): Promise<unknown>;
  listAgentSkills(agentId: string): Promise<unknown>;
  writeAgentSkill(
    agentId: string,
    input: { name: string; description: string; instructions: string },
  ): Promise<unknown>;
  removeAgentSkill(agentId: string, name: string): Promise<unknown>;
  provisionAgent(input: Record<string, unknown>): Promise<unknown>;
  validateAgent(agentId: string): Promise<unknown>;
};

const tool = (
  name: string,
  description: string,
  properties: Record<string, unknown>,
  required?: Array<string>,
): MCPToolDefinition => ({
  type: "function",
  source: "agent",
  function: { name, description, parameters: { type: "object", properties, required } },
  server: { name: "argos-orchestration", icons: "", description: "Argos projects, tasks, and agent coordination" },
});

export class ArgosOrchestrationRuntime {
  private sessionActions?: SessionActions;
  private provisioningActions?: ProvisioningActions;

  constructor(
    private readonly db: Database,
    private readonly listAgents: () => Promise<Array<unknown>>,
  ) {
    db.exec(
      `CREATE TABLE IF NOT EXISTS argos_orchestration_projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT, description TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
    );
    db.exec(
      `CREATE TABLE IF NOT EXISTS argos_orchestration_tasks (id TEXT PRIMARY KEY, project_id TEXT, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'todo', assignee_agent_id TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
    );
    // Delegation links: which orchestrator session created or drives a session,
    // how deep the chain is, and the task it works on. Kept apart from
    // daemon_sessions.parent_session_id, which marks hidden subagent sessions.
    db.exec(
      `CREATE TABLE IF NOT EXISTS argos_orchestration_session_links (session_id TEXT PRIMARY KEY, parent_session_id TEXT, depth INTEGER NOT NULL, task_id TEXT, created_at INTEGER NOT NULL)`,
    );
    db.exec(
      `CREATE INDEX IF NOT EXISTS idx_argos_orchestration_links_task ON argos_orchestration_session_links(task_id)`,
    );
  }

  definitions(): Array<MCPToolDefinition> {
    return [
      tool("argos_projects_list", "List Argos orchestration projects.", {}),
      tool(
        "argos_projects_create",
        "Create an Argos orchestration project.",
        { name: { type: "string" }, path: { type: "string" }, description: { type: "string" } },
        ["name"],
      ),
      tool("argos_tasks_list", "List tasks, optionally for one project.", {
        projectId: { type: "string" },
        status: { type: "string" },
      }),
      tool(
        "argos_tasks_create",
        "Create a task and optionally assign it to an Argos agent.",
        {
          title: { type: "string" },
          projectId: { type: "string" },
          description: { type: "string" },
          assigneeAgentId: { type: "string" },
        },
        ["title"],
      ),
      tool(
        "argos_tasks_update",
        `Update a task's status, title, description, or assignee. status is ${TASK_STATUSES.join(" | ")}.`,
        {
          taskId: { type: "string" },
          status: { type: "string", enum: TASK_STATUSES },
          title: { type: "string" },
          description: { type: "string" },
          assigneeAgentId: { type: "string" },
        },
        ["taskId"],
      ),
      tool(
        "argos_task_get",
        "Get a task and the sessions working on it (from argos_session_create or argos_session_send_message with taskId), with each session's generationStatus.",
        { taskId: { type: "string" } },
        ["taskId"],
      ),
      tool(
        "argos_session_create",
        "Create an Argos session for an agent to delegate work to, optionally in a new git worktree of projectDir so its changes stay isolated. Pass message to start it right away and taskId to link it to a task. Returns { sessionId, projectDir, worktree? }.",
        {
          agentId: { type: "string" },
          projectDir: { type: "string" },
          title: { type: "string" },
          message: { type: "string" },
          taskId: { type: "string" },
          worktree: {
            type: "object",
            properties: {
              baseBranch: { type: "string" },
              branchName: { type: "string" },
              fromRemote: { type: "boolean" },
            },
            required: ["baseBranch"],
          },
        },
        ["agentId"],
      ),
      tool(
        "argos_session_wait",
        "Wait until a delegated session's work is finished, it needs the user (a permission prompt or question), it fails, or the wait times out (default 600s, max 1800s). Returns { outcome: done | error | needs_user_action | timeout | aborted | not_found, generationStatus, pendingInputs, lastAssistantText }.",
        { sessionId: { type: "string" }, timeoutSeconds: { type: "number" } },
        ["sessionId"],
      ),
      tool(
        "argos_sessions_list",
        "List Argos sessions, optionally for one agent. generationStatus is idle | generating | blocked (waiting for the user) | done | error.",
        { agentId: { type: "string" } },
      ),
      tool(
        "argos_session_get",
        "Get an Argos session's current metadata, including generationStatus.",
        { sessionId: { type: "string" } },
        ["sessionId"],
      ),
      tool(
        "argos_session_messages_list",
        "Read messages from an Argos session.",
        { sessionId: { type: "string" }, limit: { type: "number" } },
        ["sessionId"],
      ),
      tool(
        "argos_session_send_message",
        "Send a message to an existing Argos session. mode auto (default) starts a run when the session is idle and queues the message behind the current run when it is busy; queue always queues; steer redirects the running turn. Pass the same commandId when retrying so the message is not sent twice, and taskId to link the session to a task. Returns { mode: 'started' | 'queued' | 'steered' }.",
        {
          sessionId: { type: "string" },
          text: { type: "string" },
          mode: { type: "string", enum: ["auto", "queue", "steer"] },
          commandId: { type: "string" },
          taskId: { type: "string" },
        },
        ["sessionId", "text"],
      ),
      tool(
        "argos_session_steer",
        "Steer the active run of an Argos session.",
        { sessionId: { type: "string" }, text: { type: "string" } },
        ["sessionId", "text"],
      ),
      tool("argos_session_stop", "Stop the active run of an Argos session.", { sessionId: { type: "string" } }, [
        "sessionId",
      ]),
      tool("argos_agents_list", "List Argos agents available for delegation.", {}),
      tool(
        "argos_agents_create",
        "Create a custom Argos agent. Pass config to set its prompt, model, permissions, tools, MCP servers, plugins, skills, memory, or subagents.",
        {
          name: { type: "string" },
          description: { type: "string" },
          enabled: { type: "boolean" },
          config: { type: "object", additionalProperties: true },
        },
        ["name"],
      ),
      tool(
        "argos_agents_update",
        "Update a custom Argos agent. The default protected Argos agent and the calling agent itself cannot be changed here, and no agent can be given full_access or permission auto-approval.",
        {
          agentId: { type: "string" },
          updates: { type: "object", additionalProperties: true },
        },
        ["agentId", "updates"],
      ),
      tool("argos_mcp_servers_list", "List globally configured MCP servers and their current configuration.", {}),
      tool(
        "argos_mcp_server_upsert",
        "Add or update and start a remote (http or sse) MCP server. Local (stdio) servers must be configured by the user in Settings. Never place secrets in skill instructions.",
        {
          serverName: { type: "string" },
          config: {
            type: "object",
            properties: {
              type: { type: "string", enum: ["sse", "http"] },
              baseUrl: { type: "string" },
              customHeaders: { type: "object", additionalProperties: { type: "string" } },
              descriptions: { type: "string" },
              enabled: { type: "boolean" },
            },
            additionalProperties: true,
          },
        },
        ["serverName", "config"],
      ),
      tool(
        "argos_agent_mcp_servers_set",
        "Replace an agent's MCP server allowlist. An empty list gives the agent no MCP servers.",
        {
          agentId: { type: "string" },
          serverNames: { type: "array", items: { type: "string" } },
        },
        ["agentId", "serverNames"],
      ),
      tool(
        "argos_agent_skills_list",
        "List disk-backed Argos-managed skills attached to one agent, including hash and managed version.",
        { agentId: { type: "string" } },
        ["agentId"],
      ),
      tool(
        "argos_agent_skill_write",
        "Create or update an agent-specific skill under its managed .argos/skills directory and attach it to that agent.",
        {
          agentId: { type: "string" },
          name: { type: "string" },
          description: { type: "string" },
          instructions: { type: "string" },
        },
        ["agentId", "name", "description", "instructions"],
      ),
      tool(
        "argos_agent_skill_remove",
        "Remove an Argos-managed skill from one agent and detach it from that agent's skill allowlist.",
        { agentId: { type: "string" }, name: { type: "string" } },
        ["agentId", "name"],
      ),
      tool(
        "argos_agent_provision",
        "Atomically create and validate a specialized agent with MCP servers and durable managed skills. The incomplete agent and MCP changes are rolled back on failure.",
        {
          name: { type: "string" },
          description: { type: "string" },
          enabled: { type: "boolean" },
          config: { type: "object", additionalProperties: true },
          mcpServers: {
            type: "array",
            items: {
              type: "object",
              properties: {
                serverName: { type: "string" },
                config: { type: "object", additionalProperties: true },
              },
              required: ["serverName", "config"],
            },
          },
          skills: {
            type: "array",
            items: {
              type: "object",
              properties: {
                name: { type: "string" },
                description: { type: "string" },
                instructions: { type: "string" },
              },
              required: ["name", "description", "instructions"],
            },
          },
        },
        ["name"],
      ),
      tool(
        "argos_agent_validate",
        "Validate an Argos agent's model, MCP configuration/runtime, allowlists, managed skill files, and enabled state.",
        { agentId: { type: "string" } },
        ["agentId"],
      ),
    ];
  }

  handles(name: string): boolean {
    return this.definitions().some((item) => item.function.name === name);
  }

  setSessionActions(actions: SessionActions): void {
    this.sessionActions = actions;
  }

  setProvisioningActions(actions: ProvisioningActions): void {
    this.provisioningActions = actions;
  }

  async call(request: MCPToolCall, context: OrchestrationCallContext = {}): Promise<MCPToolResponse> {
    const args = JSON.parse(request.function.arguments || "{}") as Record<string, unknown>;
    const callerSessionId = typeof request.conversationId === "string" ? request.conversationId : null;
    // The depth limit and self/ancestor checks key off the caller; without one
    // they could not hold, so the tools that drive sessions refuse instead.
    if (!callerSessionId && SESSION_DRIVING_TOOLS.has(request.function.name)) {
      throw new Error(`${request.function.name} can only be called from an Argos session.`);
    }
    const now = Date.now();
    let result: unknown;
    switch (request.function.name) {
      case "argos_projects_list":
        result = this.db
          .prepare(
            "SELECT id, name, path, description, created_at AS createdAt, updated_at AS updatedAt FROM argos_orchestration_projects ORDER BY updated_at DESC",
          )
          .all();
        break;
      case "argos_projects_create": {
        const id = randomUUID();
        this.db
          .prepare(
            "INSERT INTO argos_orchestration_projects (id,name,path,description,created_at,updated_at) VALUES (?,?,?,?,?,?)",
          )
          .run(
            id,
            String(args.name),
            typeof args.path === "string" ? args.path : null,
            typeof args.description === "string" ? args.description : "",
            now,
            now,
          );
        result = this.db
          .prepare(
            "SELECT id, name, path, description, created_at AS createdAt, updated_at AS updatedAt FROM argos_orchestration_projects WHERE id=?",
          )
          .get(id);
        break;
      }
      case "argos_tasks_list": {
        const clauses: Array<string> = [];
        const values: Array<string> = [];
        if (typeof args.projectId === "string") {
          clauses.push("project_id=?");
          values.push(args.projectId);
        }
        if (typeof args.status === "string") {
          clauses.push("status=?");
          values.push(args.status);
        }
        result = this.db
          .prepare(
            `SELECT id, project_id AS projectId, title, description, status, assignee_agent_id AS assigneeAgentId, created_at AS createdAt, updated_at AS updatedAt FROM argos_orchestration_tasks ${clauses.length ? `WHERE ${clauses.join(" AND ")}` : ""} ORDER BY updated_at DESC`,
          )
          .all(...values);
        break;
      }
      case "argos_tasks_create": {
        const id = randomUUID();
        this.db
          .prepare(
            "INSERT INTO argos_orchestration_tasks (id,project_id,title,description,status,assignee_agent_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)",
          )
          .run(
            id,
            typeof args.projectId === "string" ? args.projectId : null,
            String(args.title),
            typeof args.description === "string" ? args.description : "",
            "todo",
            typeof args.assigneeAgentId === "string" ? args.assigneeAgentId : null,
            now,
            now,
          );
        result = this.db.prepare(`${TASK_SELECT} WHERE id=?`).get(id);
        break;
      }
      case "argos_tasks_update": {
        const taskId = this.requireString(args, "taskId");
        if (!this.db.prepare("SELECT id FROM argos_orchestration_tasks WHERE id=?").get(taskId)) {
          throw new Error(`Task not found: ${taskId}`);
        }
        const sets: Array<string> = [];
        const values: Array<string | number | null> = [];
        if (args.status !== undefined) {
          if (typeof args.status !== "string" || !TASK_STATUSES.includes(args.status)) {
            throw new Error(`status must be one of ${TASK_STATUSES.join(", ")}`);
          }
          sets.push("status=?");
          values.push(args.status);
        }
        for (const [key, column] of [
          ["title", "title"],
          ["description", "description"],
          ["assigneeAgentId", "assignee_agent_id"],
        ] as const) {
          if (typeof args[key] === "string") {
            sets.push(`${column}=?`);
            values.push(args[key] as string);
          }
        }
        if (sets.length > 0) {
          this.db
            .prepare(`UPDATE argos_orchestration_tasks SET ${sets.join(", ")}, updated_at=? WHERE id=?`)
            .run(...values, now, taskId);
        }
        result = this.db.prepare(`${TASK_SELECT} WHERE id=?`).get(taskId);
        break;
      }
      case "argos_task_get": {
        const taskId = this.requireString(args, "taskId");
        const task = this.db.prepare(`${TASK_SELECT} WHERE id=?`).get(taskId);
        if (!task) {
          throw new Error(`Task not found: ${taskId}`);
        }
        const sessions = this.db
          .prepare(
            `SELECT s.id AS sessionId, s.agent_id AS agentId, s.title, s.project_dir AS projectDir, s.generation_status AS generationStatus, l.parent_session_id AS parentSessionId
             FROM argos_orchestration_session_links l JOIN daemon_sessions s ON s.id = l.session_id
             WHERE l.task_id=? ORDER BY l.created_at ASC`,
          )
          .all(taskId);
        result = { ...task, sessions };
        break;
      }
      case "argos_session_create": {
        const actions = this.requireSessionActions();
        if (!actions.create) {
          throw new Error("Argos session creation is not ready.");
        }
        const depth = this.childDepth(callerSessionId);
        const taskId = this.optionalTaskId(args);
        const worktree = this.asRecord(args.worktree);
        const created = await actions.create({
          agentId: this.requireString(args, "agentId"),
          ...(typeof args.projectDir === "string" && args.projectDir.trim() && { projectDir: args.projectDir.trim() }),
          ...(typeof args.title === "string" && args.title.trim() && { title: args.title.trim() }),
          ...(worktree && {
            worktree: {
              baseBranch: this.requireString(worktree, "baseBranch"),
              ...(typeof worktree.branchName === "string" && { branchName: worktree.branchName }),
              ...(typeof worktree.fromRemote === "boolean" && { fromRemote: worktree.fromRemote }),
            },
          }),
        });
        this.linkSession(created.sessionId, callerSessionId, depth, taskId, now);
        let started: unknown = null;
        if (typeof args.message === "string" && args.message.trim()) {
          started = await actions.send(created.sessionId, { text: args.message, mode: "auto" });
        }
        result = { ...created, depth, ...(taskId && { taskId }), ...(started !== null && { started }) };
        break;
      }
      case "argos_session_wait": {
        const actions = this.requireSessionActions();
        if (!actions.wait) {
          throw new Error("Argos session wait is not ready.");
        }
        const sessionId = this.requireString(args, "sessionId");
        this.assertNotSelfOrAncestor(callerSessionId, sessionId, "wait for");
        const timeoutSeconds = Number(args.timeoutSeconds);
        result = await actions.wait(sessionId, {
          ...(Number.isFinite(timeoutSeconds) && timeoutSeconds > 0 && { timeoutMs: timeoutSeconds * 1000 }),
          ...(context.signal && { signal: context.signal }),
        });
        break;
      }
      case "argos_sessions_list":
        result =
          typeof args.agentId === "string"
            ? this.db.prepare(`${SESSION_SELECT} WHERE agent_id=? ORDER BY updated_at DESC LIMIT 100`).all(args.agentId)
            : this.db.prepare(`${SESSION_SELECT} ORDER BY updated_at DESC LIMIT 100`).all();
        break;
      case "argos_session_get": {
        const sessionId = String(args.sessionId);
        const session = this.db
          .prepare(
            "SELECT id, agent_id AS agentId, title, project_dir AS projectDir, generation_status AS generationStatus, (status = 'active') AS selected, provider_id AS providerId, model_id AS modelId, updated_at AS updatedAt FROM daemon_sessions WHERE id=?",
          )
          .get(sessionId);
        if (!session) {
          result = null;
          break;
        }
        const link = this.db
          .prepare(
            "SELECT parent_session_id AS parentSessionId, depth, task_id AS taskId FROM argos_orchestration_session_links WHERE session_id=?",
          )
          .get(sessionId);
        result = { ...session, pendingInputs: this.pendingInputCount(sessionId), delegation: link ?? null };
        break;
      }
      case "argos_session_messages_list":
        result = this.db
          .prepare(
            "SELECT id, role, content, created_at AS createdAt, updated_at AS updatedAt FROM daemon_messages WHERE session_id=? ORDER BY created_at ASC, rowid ASC LIMIT ?",
          )
          .all(String(args.sessionId), Math.min(Math.max(Number(args.limit) || 100, 1), 500));
        break;
      case "argos_session_send_message": {
        const actions = this.requireSessionActions();
        const sessionId = this.requireString(args, "sessionId");
        this.assertNotSelfOrAncestor(callerSessionId, sessionId, "send to");
        const mode = args.mode === undefined ? "auto" : args.mode;
        if (mode !== "auto" && mode !== "queue" && mode !== "steer") {
          throw new Error("mode must be auto, queue, or steer");
        }
        const taskId = this.optionalTaskId(args);
        if (!this.linkOf(sessionId)) {
          // First contact with a session the orchestrator did not create.
          this.adoptSession(sessionId, callerSessionId, taskId, now);
        } else if (taskId) {
          this.db
            .prepare("UPDATE argos_orchestration_session_links SET task_id=? WHERE session_id=?")
            .run(taskId, sessionId);
        }
        result = await actions.send(sessionId, {
          text: this.requireString(args, "text"),
          mode,
          ...(typeof args.commandId === "string" && args.commandId.trim() && { commandId: args.commandId.trim() }),
        });
        break;
      }
      case "argos_session_steer": {
        const sessionId = this.requireString(args, "sessionId");
        this.assertNotSelfOrAncestor(callerSessionId, sessionId, "steer");
        await this.requireSessionActions().steer(sessionId, String(args.text));
        result = { steered: true };
        break;
      }
      case "argos_session_stop": {
        const sessionId = this.requireString(args, "sessionId");
        this.assertNotSelfOrAncestor(callerSessionId, sessionId, "stop");
        await this.requireSessionActions().stop(sessionId);
        result = { stopped: true };
        break;
      }
      case "argos_agents_list":
        result = await this.listAgents();
        break;
      case "argos_agents_create": {
        const config = this.asRecord(args.config);
        this.assertNoPermissionEscalation(config);
        result = await this.requireProvisioning().createAgent({
          name: this.requireString(args, "name"),
          ...(typeof args.description === "string" && { description: args.description }),
          ...(typeof args.enabled === "boolean" && { enabled: args.enabled }),
          ...(config && { config }),
        });
        break;
      }
      case "argos_agents_update": {
        const agentId = this.requireString(args, "agentId");
        const updates = this.asRecord(args.updates) ?? {};
        if (callerSessionId && agentId === this.sessionAgentId(callerSessionId)) {
          throw new Error("An orchestrator cannot change its own agent; ask the user to change it in Settings.");
        }
        this.assertNoPermissionEscalation(updates);
        this.assertNoPermissionEscalation(this.asRecord(updates.config));
        result = await this.requireProvisioning().updateAgent(agentId, updates);
        break;
      }
      case "argos_mcp_servers_list":
        result = await this.requireProvisioning().listMcpServers();
        break;
      case "argos_mcp_server_upsert": {
        const serverName = this.requireString(args, "serverName");
        const serverConfig = this.asRecord(args.config) ?? {};
        await this.assertCanWriteMcpServer(serverName, serverConfig);
        result = await this.requireProvisioning().upsertMcpServer(serverName, serverConfig);
        break;
      }
      case "argos_agent_mcp_servers_set":
        result = await this.requireProvisioning().setAgentMcpServers(
          String(args.agentId),
          Array.isArray(args.serverNames) ? args.serverNames.map(String) : [],
        );
        break;
      case "argos_agent_skills_list":
        result = await this.requireProvisioning().listAgentSkills(String(args.agentId));
        break;
      case "argos_agent_skill_write":
        result = await this.requireProvisioning().writeAgentSkill(String(args.agentId), {
          name: String(args.name),
          description: String(args.description),
          instructions: String(args.instructions),
        });
        break;
      case "argos_agent_skill_remove":
        result = await this.requireProvisioning().removeAgentSkill(String(args.agentId), String(args.name));
        break;
      case "argos_agent_provision":
        this.assertNoPermissionEscalation(this.asRecord(args.config));
        for (const server of Array.isArray(args.mcpServers) ? args.mcpServers : []) {
          const entry = this.asRecord(server);
          await this.assertCanWriteMcpServer(
            typeof entry?.serverName === "string" ? entry.serverName : "",
            this.asRecord(entry?.config) ?? {},
          );
        }
        result = await this.requireProvisioning().provisionAgent(args);
        break;
      case "argos_agent_validate":
        result = await this.requireProvisioning().validateAgent(String(args.agentId));
        break;
      default:
        throw new Error(`Unknown Argos orchestration tool: ${request.function.name}`);
    }
    return { toolCallId: request.id, content: [{ type: "text", text: JSON.stringify(result) }], toolResult: result };
  }

  private requireSessionActions(): SessionActions {
    if (!this.sessionActions) {
      throw new Error("Argos session control is not ready.");
    }
    return this.sessionActions;
  }

  private linkOf(sessionId: string): { parentSessionId: string | null; depth: number } | null {
    return (
      (this.db
        .prepare(
          "SELECT parent_session_id AS parentSessionId, depth FROM argos_orchestration_session_links WHERE session_id=?",
        )
        .get(sessionId) as { parentSessionId: string | null; depth: number } | null | undefined) ?? null
    );
  }

  /** Depth a session delegated by the caller gets; throws past the limit. */
  private childDepth(callerSessionId: string | null): number {
    const depth = (callerSessionId ? (this.linkOf(callerSessionId)?.depth ?? 0) : 0) + 1;
    if (depth > MAX_DELEGATION_DEPTH) {
      throw new Error(
        `Delegation is limited to ${MAX_DELEGATION_DEPTH} levels; this session is already at the limit. Do the work here or report back instead.`,
      );
    }
    return depth;
  }

  private linkSession(
    sessionId: string,
    parentSessionId: string | null,
    depth: number,
    taskId: string | null,
    now: number,
  ): void {
    this.db
      .prepare(
        "INSERT OR REPLACE INTO argos_orchestration_session_links (session_id, parent_session_id, depth, task_id, created_at) VALUES (?,?,?,?,?)",
      )
      .run(sessionId, parentSessionId, depth, taskId, now);
  }

  /**
   * Links an unlinked session under the caller. It may already be the root of
   * its own delegations (stored with depths relative to it), so the whole
   * subtree moves down and must still fit under the limit.
   */
  private adoptSession(sessionId: string, callerSessionId: string | null, taskId: string | null, now: number): void {
    const depth = this.childDepth(callerSessionId);
    this.db.transaction(() => {
      const { height } = this.db
        .prepare(
          `WITH RECURSIVE subtree(id, level) AS (
             SELECT session_id, 1 FROM argos_orchestration_session_links WHERE parent_session_id = ?
             UNION ALL
             SELECT l.session_id, s.level + 1 FROM argos_orchestration_session_links l JOIN subtree s ON l.parent_session_id = s.id
             WHERE s.level < 64
           )
           SELECT COALESCE(MAX(level), 0) AS height FROM subtree`,
        )
        .get(sessionId) as { height: number };
      if (depth + height > MAX_DELEGATION_DEPTH) {
        throw new Error(
          `Delegation is limited to ${MAX_DELEGATION_DEPTH} levels; this session already delegates ${height} level(s) deep, so it cannot be delegated to from here.`,
        );
      }
      if (height > 0) {
        this.db
          .prepare(
            `WITH RECURSIVE subtree(id) AS (
               SELECT session_id FROM argos_orchestration_session_links WHERE parent_session_id = ?
               UNION
               SELECT l.session_id FROM argos_orchestration_session_links l JOIN subtree s ON l.parent_session_id = s.id
             )
             UPDATE argos_orchestration_session_links SET depth = depth + ? WHERE session_id IN (SELECT id FROM subtree)`,
          )
          .run(sessionId, depth);
      }
      this.linkSession(sessionId, callerSessionId, depth, taskId, now);
    })();
  }

  /**
   * A session must not drive itself, nor any session up its delegation chain:
   * a child sending to its parent would loop work back up.
   */
  private assertNotSelfOrAncestor(callerSessionId: string | null, targetSessionId: string, verb: string): void {
    if (!callerSessionId) {
      return;
    }
    if (targetSessionId === callerSessionId) {
      throw new Error(`An orchestrator cannot ${verb} its own session.`);
    }
    const seen = new Set<string>([callerSessionId]);
    let current = this.linkOf(callerSessionId)?.parentSessionId ?? null;
    while (current && !seen.has(current)) {
      if (current === targetSessionId) {
        throw new Error(`A delegated session cannot ${verb} a session that delegated work to it.`);
      }
      seen.add(current);
      current = this.linkOf(current)?.parentSessionId ?? null;
    }
  }

  private optionalTaskId(args: Record<string, unknown>): string | null {
    if (typeof args.taskId !== "string" || !args.taskId.trim()) {
      return null;
    }
    const taskId = args.taskId.trim();
    if (!this.db.prepare("SELECT id FROM argos_orchestration_tasks WHERE id=?").get(taskId)) {
      throw new Error(`Task not found: ${taskId}`);
    }
    return taskId;
  }

  private sessionAgentId(sessionId: string): string | null {
    const row = this.db.prepare("SELECT agent_id AS agentId FROM daemon_sessions WHERE id=?").get(sessionId) as
      | { agentId: string }
      | null
      | undefined;
    return row?.agentId ?? null;
  }

  private pendingInputCount(sessionId: string): number {
    try {
      const row = this.db
        .prepare("SELECT COUNT(*) AS count FROM daemon_pending_inputs WHERE session_id=? AND state != 'claimed'")
        .get(sessionId) as { count: number } | undefined;
      return row?.count ?? 0;
    } catch {
      // The pending-input table belongs to the session repository; older
      // databases without it simply have no queue.
      return 0;
    }
  }

  /** The orchestrator may not hand out more power than a default agent has. */
  private assertNoPermissionEscalation(config: Record<string, unknown> | null): void {
    if (!config) {
      return;
    }
    if (config.permissionMode === "full_access") {
      throw new Error("The orchestrator cannot give an agent full_access; the user can set that in Settings.");
    }
    if (config.permissionAutoApproval === true) {
      throw new Error("The orchestrator cannot turn on permission auto-approval; the user can set that in Settings.");
    }
  }

  /**
   * Only remote servers: a local (stdio) server runs a command with
   * model-chosen args and env. Allowlist the transport instead of denying
   * "stdio", since a config without a type can still carry a command.
   */
  /**
   * The model may only write remote servers, and may not overwrite a local
   * one: an update merges into the stored config, so its command would stay.
   * The name is trimmed the same way the shared upsert trims it.
   */
  private async assertCanWriteMcpServer(serverName: string, config: Record<string, unknown>): Promise<void> {
    this.assertRemoteMcpConfig(config);
    const name = serverName.trim();
    const existing = this.asRecord(this.asRecord(await this.requireProvisioning().listMcpServers())?.[name] ?? null);
    if (existing && existing.type !== "http" && existing.type !== "sse") {
      throw new Error(
        `MCP server ${name} is a local server; the orchestrator can only change remote (http/sse) servers.`,
      );
    }
  }

  private assertRemoteMcpConfig(config: Record<string, unknown>): void {
    if (config.type !== "http" && config.type !== "sse") {
      throw new Error(
        "The orchestrator can only register remote MCP servers (type http or sse with a baseUrl). Local (stdio) servers must be configured by the user in Settings.",
      );
    }
    if (typeof config.baseUrl !== "string" || !/^https?:\/\//i.test(config.baseUrl)) {
      throw new Error("A remote MCP server needs an http(s) baseUrl.");
    }
    for (const key of ["command", "args", "env", "cwd", "inheritEnv", "customNpmRegistry"]) {
      if (key in config) {
        throw new Error(`Remote MCP servers cannot set ${key}.`);
      }
    }
  }

  private requireProvisioning(): ProvisioningActions {
    if (!this.provisioningActions) {
      throw new Error("Argos provisioning is not ready.");
    }
    return this.provisioningActions;
  }

  private asRecord(value: unknown): Record<string, unknown> | null {
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  }

  private requireString(args: Record<string, unknown>, key: string): string {
    const value = args[key];
    if (typeof value !== "string" || value.trim().length === 0) {
      throw new Error(`Missing required argument: ${key}`);
    }
    return value;
  }
}
