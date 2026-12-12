// A draft ACP session for a new chat.
//
// An ACP agent only exposes its config options (model, modes) once a session runs, and
// starting one needs a folder. The desktop creates a draft session as soon as an ACP agent
// and a project folder are picked (`NewThreadPage` → `sessions.ensureAcpDraft`), so its
// model and mode chips work before the first message. The phone does the same: the draft is
// read by the chips and the first message runs in it, which `chat.sendMessage` activates and
// titles like any other new chat.
import type { ArgosClient } from "./argos";

export type AcpDraft = { sessionId: string; agentId: string; projectDir: string };

type DraftSession = { id?: string; agentId?: string; projectDir?: string | null };

/**
 * Creates an isolated draft session for this agent and folder. Resolves null when the
 * daemon can't start the agent (not installed, waiting for a login): the chat then opens
 * without the agent's chips, exactly as before.
 */
export async function ensureAcpDraft(
  client: Pick<ArgosClient, "route">,
  agentId: string,
  projectDir: string,
): Promise<AcpDraft | null> {
  try {
    const { session, isolated } = await client.route<{ session: DraftSession | null; isolated?: boolean }>(
      "sessions.ensureAcpDraft",
      {
        agentId,
        projectDir,
        isolated: true,
      },
    );
    const sessionId = typeof session?.id === "string" ? session.id.trim() : "";
    if (isolated !== true || !sessionId) {
      return null;
    }
    return { sessionId, agentId, projectDir };
  } catch (error) {
    console.warn("[chat] ensureAcpDraft failed", error);
    return null;
  }
}
