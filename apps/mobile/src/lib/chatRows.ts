import type { Conversation } from "./conversations";
import { baseName, projectKey } from "./projects";
import type { Project } from "./projects";
import { relativeTime } from "./time";

export type ChatBadge = "attention" | "online" | "danger";

/** Everything a chat list row displays, prepared before the native list binds it. */
export type ChatRowData = {
  chat: Conversation;
  title: string;
  details: string;
  badge: ChatBadge | null;
  pinned: boolean;
  agentName: string;
};

function badgeFor(status: Conversation["status"]): ChatBadge | null {
  switch (status) {
    case "blocked":
      return "attention";
    case "generating":
      return "online";
    case "error":
      return "danger";
    default:
      return null;
  }
}

export function buildChatRow(
  chat: Conversation,
  agentName: string,
  projectName: string,
  now = Date.now(),
): ChatRowData {
  return {
    chat,
    title: chat.title.trim() || "Untitled chat",
    details: [agentName, projectName, relativeTime(chat.updatedAt, now)].filter(Boolean).join(" · "),
    badge: badgeFor(chat.status),
    pinned: chat.pinned,
    agentName,
  };
}

/** Project labels indexed once so a refresh doesn't normalize every path for every row. */
function projectLabelMap(projects: Array<Project>): Map<string, string> {
  const labels = new Map<string, string>();
  for (const project of projects) {
    labels.set(project.key, project.name);
  }
  for (const project of projects) {
    for (const worktree of project.worktrees) {
      const key = projectKey(worktree);
      if (!labels.has(key)) {
        labels.set(key, project.name);
      }
    }
  }
  return labels;
}

/** Builds row models for a batch of chats; caller supplies the same timestamp for all rows. */
export function buildChatRows(
  conversations: Array<Conversation>,
  agentNames: Map<string, string>,
  projects: Array<Project>,
  now = Date.now(),
): Array<ChatRowData> {
  const labels = projectLabelMap(projects);
  return conversations.map((chat) => {
    const agentName = agentNames.get(chat.agentId) ?? chat.agentId;
    const projectName = chat.projectDir ? (labels.get(projectKey(chat.projectDir)) ?? baseName(chat.projectDir)) : "";
    return buildChatRow(chat, agentName, projectName, now);
  });
}

/** True when a refreshed row would look and navigate the same, so native can keep its version. */
export function sameChatRow(a: ChatRowData, b: ChatRowData): boolean {
  return (
    a.chat.id === b.chat.id &&
    a.chat.title === b.chat.title &&
    a.chat.agentId === b.chat.agentId &&
    a.chat.projectDir === b.chat.projectDir &&
    a.chat.status === b.chat.status &&
    a.chat.updatedAt === b.chat.updatedAt &&
    a.chat.pinned === b.chat.pinned &&
    a.title === b.title &&
    a.details === b.details &&
    a.badge === b.badge &&
    a.pinned === b.pinned &&
    a.agentName === b.agentName
  );
}
