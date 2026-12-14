import { createOpenRouterDecisionsClient, isOpenRouterDecisionsBaseUrl } from "@argos/backend-core";
import type { DecisionsQuestion } from "@argos/backend-core";
import type { MCPToolCall, MCPToolDefinition, MCPToolResponse } from "@argos/shared/types/core/mcp";
import { DECIDE_TOOL_DEFINITION, DECIDE_TOOL_NAME, formatDecisions, parseDecideInput } from "./decideTool";

/**
 * Daemon-side dispatch for the `argos_decide` tool. Resolves the calling
 * session's agent, its configured decision model and OpenRouter provider, and
 * forwards the typed questions to the Decisions API. Config problems throw
 * (visible tool failure); input problems come back as text so the agent can
 * correct them; a model refusal is a normal answer. See docs/features/agent-decision-tool.
 */
export class DaemonDecisionsRuntime {
  private readonly configPresenter: any;
  private readonly sessionRepository: any;
  private readonly fetchImpl?: typeof fetch;

  constructor(deps: { configPresenter: any; sessionRepository: any; fetchImpl?: typeof fetch }) {
    this.configPresenter = deps.configPresenter;
    this.sessionRepository = deps.sessionRepository;
    this.fetchImpl = deps.fetchImpl;
  }

  toolDefinitions(): Array<MCPToolDefinition> {
    return [DECIDE_TOOL_DEFINITION];
  }

  handlesTool(name: string | undefined): boolean {
    return name === DECIDE_TOOL_NAME;
  }

  async callDecideTool(request: MCPToolCall): Promise<MCPToolResponse> {
    let raw: unknown = request.function.arguments;
    if (typeof raw === "string") {
      try {
        raw = JSON.parse(raw);
      } catch {
        return this.textResponse(request, "argos_decide input invalid: arguments are not valid JSON.");
      }
    }
    const parsed = parseDecideInput(raw);
    if (!parsed.ok) {
      return this.textResponse(request, parsed.error);
    }

    const session = request.conversationId ? await this.sessionRepository.get(request.conversationId) : null;
    if (!session?.agentId) {
      throw new Error("argos_decide requires an active session with an agent.");
    }
    const agent = await this.configPresenter.resolveArgosAgentConfig(session.agentId);
    const providerId = agent?.decisionModel?.providerId?.trim();
    const modelId = agent?.decisionModel?.modelId?.trim();
    if (!providerId || !modelId) {
      throw new Error(
        "argos_decide is not configured for this agent: pick a decision model in Settings → Agents → Behavior.",
      );
    }
    const provider = (
      this.configPresenter.getProviders() as Array<{
        id: string;
        apiKey: string;
        baseUrl: string;
        enable?: boolean;
      }>
    ).find((item) => item.id === providerId);
    if (!provider?.apiKey || provider.enable === false) {
      throw new Error(`argos_decide provider "${providerId}" is missing or disabled.`);
    }
    if (!isOpenRouterDecisionsBaseUrl(provider.baseUrl)) {
      throw new Error(`argos_decide provider "${providerId}" does not point at the OpenRouter decisions endpoint.`);
    }

    const client = createOpenRouterDecisionsClient({
      apiKey: provider.apiKey,
      sessionId: session.agentId,
      ...(this.fetchImpl && { fetchImpl: this.fetchImpl }),
    });
    const response = await client.ask({
      model: modelId,
      state: parsed.input.state,
      questions: parsed.input.questions as Record<string, DecisionsQuestion>,
    });
    return this.textResponse(request, formatDecisions(modelId, response));
  }

  private textResponse(request: MCPToolCall, text: string): MCPToolResponse {
    return {
      toolCallId: request.id,
      content: [{ type: "text", text }],
    };
  }
}
