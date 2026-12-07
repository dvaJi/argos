// Chat-level actions the desktop offers: rename, pin, archive, delete, fork, and turn
// retry, edit, undo and redo. Thin wrappers over the daemon's `sessions.*` routes.
import type { ArgosClient } from "./argos";

export async function renameChat(client: ArgosClient, sessionId: string, title: string): Promise<void> {
  await client.route("sessions.rename", { sessionId, title: title.trim() });
}

export async function setChatPinned(client: ArgosClient, sessionId: string, pinned: boolean): Promise<void> {
  await client.route("sessions.togglePinned", { sessionId, pinned });
}

export async function setChatArchived(client: ArgosClient, sessionId: string, archived: boolean): Promise<void> {
  await client.route("sessions.setArchived", { sessionId, archived });
}

export async function deleteChat(client: ArgosClient, sessionId: string): Promise<void> {
  await client.route("sessions.delete", { sessionId });
}

/** A new chat holding this one's messages up to and including `messageId`. Resolves with its id. */
export async function forkChat(client: ArgosClient, sessionId: string, messageId: string): Promise<string> {
  const { session } = await client.route<{ session: { id: string } }>("sessions.fork", {
    sourceSessionId: sessionId,
    targetMessageId: messageId,
  });
  return session.id;
}

/**
 * Runs a turn again: the server drops the user message the turn started from (or this user
 * message) and everything after it, then sends that message again.
 */
export async function retryTurn(client: ArgosClient, sessionId: string, messageId: string): Promise<void> {
  await client.route("sessions.retryMessage", { sessionId, messageId });
}

/** Replaces a user message's text and runs the turn again from it, like the desktop's edit. */
export async function editAndResend(
  client: ArgosClient,
  sessionId: string,
  messageId: string,
  text: string,
): Promise<void> {
  await client.route("sessions.editUserMessage", { sessionId, messageId, text: text.trim() });
  await retryTurn(client, sessionId, messageId);
}

export type UndoState = { available: boolean; canRedo: boolean; userMessageId: string | null };
export type UndoResult = {
  userMessageId: string;
  inputText: string;
  restored: Array<string>;
  deleted: Array<string>;
  skipped: Array<string>;
};

/** Whether the latest finished turn can be undone (its file changes restored and its messages removed). */
export async function fetchUndoState(client: ArgosClient, sessionId: string): Promise<UndoState> {
  return client.route<UndoState>("sessions.undoState", { sessionId });
}

export async function undoTurn(client: ArgosClient, sessionId: string, userMessageId: string): Promise<UndoResult> {
  return client.route<UndoResult>("sessions.undo", { sessionId, userMessageId });
}

export async function redoTurn(client: ArgosClient, sessionId: string, userMessageId: string): Promise<void> {
  await client.route("sessions.redo", { sessionId, userMessageId });
}

/** "2 files reverted, 1 skipped." for an undo; empty when it touched no files. */
export function describeUndo(result: Pick<UndoResult, "restored" | "deleted" | "skipped">): string {
  const files = result.restored.length + result.deleted.length;
  if (files === 0) {
    return "";
  }
  const skipped = result.skipped.length > 0 ? `, ${result.skipped.length} skipped` : "";
  return `${files} ${files === 1 ? "file" : "files"} reverted${skipped}.`;
}
