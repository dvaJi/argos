import zod from "zod";
import type { DecisionsQuestion, DecisionsResponse } from "@argos/backend-core";
import type { MCPToolDefinition } from "@argos/shared/types/core/mcp";

/**
 * The `argos_decide` tool: lets an agent session consult its configured
 * decision model (OpenRouter Decisions API — typed questions answered with
 * probabilities, not generated text). The definition lives here; the daemon
 * dispatch (`DaemonDecisionsRuntime`) resolves the agent's decision model and
 * provider at call time. See docs/features/agent-decision-tool.
 */

export const DECIDE_TOOL_NAME = "argos_decide";

/** Upper bound on questions per call — decision models price per question. */
export const MAX_DECIDE_QUESTIONS = 8;

/** Hard cap on the serialized state, mirroring the API's practical input size. */
const MAX_STATE_CHARS = 20_000;

export const DECIDE_TOOL_DEFINITION: MCPToolDefinition = {
  type: "function",
  source: "agent",
  function: {
    name: DECIDE_TOOL_NAME,
    description:
      "Ask this agent's decision model — a classifier, not a chat model — typed questions about a state and get answers with probabilities. " +
      "Use it for bounded judgments: go/no-go before acting, classifying a cause, scoring severity. " +
      "It cannot chat, browse, or run tools; give it the exact context the questions need.",
    parameters: {
      type: "object",
      properties: {
        state: {
          anyOf: [{ type: "string" }, { type: "object" }],
          description:
            "The content to judge: plain text or a JSON object. Include only what the questions need (e.g. a log excerpt, a diff summary, relevant metadata).",
        },
        questions: {
          type: "object",
          description:
            'Question id → typed question (1-8). Types: "noul" answers true/false with a probability; "choice" picks one criteria option id; "score" returns an index into the ordered criteria list.',
          additionalProperties: {
            type: "object",
            properties: {
              type: { type: "string", enum: ["noul", "choice", "score"], description: "The answer shape you want." },
              instructions: { type: "string", description: "What this question means in context." },
              criteria: {
                description:
                  'noul: {"true": "…", "false": "…"} outcome guidance (optional). choice: {"optionId": "guidance"} with 2+ options (required). score: ["level 0 desc", "level 1 desc", …] ordered by severity (required).',
              },
            },
            required: ["type"],
          },
        },
      },
      required: ["state", "questions"],
    },
  },
  server: {
    name: "argos-decisions",
    icons: "\u{1F3AF}",
    description: "Agent decision model (OpenRouter Decisions API)",
  },
};

export interface DecideInput {
  state: string | Record<string, unknown>;
  questions: Record<string, DecisionsQuestion>;
}

const questionSchema = zod.object({
  type: zod.enum(["noul", "choice", "score"]),
  instructions: zod.string().min(1).max(2000).optional(),
  criteria: zod.unknown().optional(),
});

const inputSchema = zod.object({
  state: zod.union([zod.string().max(MAX_STATE_CHARS), zod.record(zod.string(), zod.unknown())]),
  questions: zod.record(zod.string().min(1).max(64), questionSchema),
});

const isChoiceCriteria = (criteria: unknown): criteria is Record<string, string | null> =>
  typeof criteria === "object" &&
  criteria !== null &&
  !Array.isArray(criteria) &&
  Object.entries(criteria).length >= 2 &&
  Object.values(criteria).every((value) => typeof value === "string" || value === null);

const isScoreCriteria = (criteria: unknown): criteria is Array<string> =>
  Array.isArray(criteria) && criteria.length >= 2 && criteria.every((level) => typeof level === "string");

const isNoulCriteria = (criteria: unknown): criteria is { true?: string; false?: string } =>
  typeof criteria === "object" &&
  criteria !== null &&
  !Array.isArray(criteria) &&
  Object.values(criteria).every((value) => typeof value === "string" || value === undefined);

/** Parse and validate a tool-call payload; errors are returned as text so the agent can correct them. */
export function parseDecideInput(raw: unknown): { ok: true; input: DecideInput } | { ok: false; error: string } {
  const parsed = inputSchema.safeParse(raw);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`)
      .join("; ");
    return { ok: false, error: `argos_decide input invalid (${detail}).` };
  }
  const questions = parsed.data.questions;
  const ids = Object.keys(questions);
  if (ids.length === 0) {
    return { ok: false, error: "argos_decide needs at least one question." };
  }
  if (ids.length > MAX_DECIDE_QUESTIONS) {
    return { ok: false, error: `argos_decide accepts at most ${MAX_DECIDE_QUESTIONS} questions (got ${ids.length}).` };
  }
  for (const [id, question] of Object.entries(questions)) {
    if (question.type === "choice" && !isChoiceCriteria(question.criteria)) {
      return {
        ok: false,
        error: `Question "${id}" (choice) needs criteria: {"optionId": "guidance"} with at least two options.`,
      };
    }
    if (question.type === "score" && !isScoreCriteria(question.criteria)) {
      return {
        ok: false,
        error: `Question "${id}" (score) needs criteria: an ordered array of at least two level descriptions.`,
      };
    }
    if (question.type === "noul" && question.criteria !== undefined && !isNoulCriteria(question.criteria)) {
      return { ok: false, error: `Question "${id}" (noul) criteria must be {"true"?, "false"?} strings.` };
    }
  }
  return { ok: true, input: parsed.data as DecideInput };
}

const percent = (value: number | undefined): string =>
  typeof value === "number" && Number.isFinite(value) ? ` (${Math.round(value * 100)}%)` : "";

/** Render a Decisions API response as compact agent-readable text. */
export function formatDecisions(modelId: string, response: DecisionsResponse): string {
  const lines = Object.entries(response.answers).map(([id, answer]) => {
    if (answer.type === "noul") {
      return `- ${id}: ${answer.noul >= 0.5 ? "true" : "false"} — probability ${answer.noul.toFixed(2)}${percent(answer.confidence)}`;
    }
    if (answer.type === "choice") {
      const top = Object.entries(answer.probabilities ?? {})
        .sort((left, right) => right[1] - left[1])
        .slice(0, 4)
        .map(([option, probability]) => `${option} ${probability.toFixed(2)}`)
        .join(", ");
      return `- ${id}: "${answer.choice}"${top ? ` — probabilities: ${top}` : ""}${percent(answer.confidence)}`;
    }
    if (answer.type === "score") {
      const legend = answer.legend?.[String(answer.score)];
      return `- ${id}: score ${answer.score}${legend ? ` (${legend})` : ""}${percent(answer.confidence)}`;
    }
    return `- ${id}: the model refused to answer`;
  });
  const usage = `Usage: ${response.usage.inputTokens} in / ${response.usage.outputTokens} out tokens${
    typeof response.usage.cost === "number" ? ` (${response.usage.cost} credits)` : ""
  }`;
  return `Decisions from ${modelId}:\n${lines.join("\n")}\n${usage}`;
}
