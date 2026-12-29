import type { Conversation } from "./conversations";
import { baseName, projectKey } from "./projects";
import type { Project } from "./projects";
import { relativeTime } from "./time";

export type ChatBadge = "attention" | "online" | "danger";

/** Everything a chat list row displays, prepared before the native list binds it. */
export type ChatRowData = {
  chat: Conversation;
  title: string;
  /** Agent and project. */
  details: string;
  /** Age of the last activity ("5m"), on the right. */
  time: string;
  badge: ChatBadge | null;
  pinned: boolean;
  agentName: string;
  /** Empty when the chat has no project. */
  projectName: string;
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
    details: [agentName, projectName].filter(Boolean).join(" · "),
    time: relativeTime(chat.updatedAt, now),
    badge: badgeFor(chat.status),
    pinned: chat.pinned,
    agentName,
    projectName,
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
    a.time === b.time &&
    a.badge === b.badge &&
    a.pinned === b.pinned &&
    a.agentName === b.agentName &&
    a.projectName === b.projectName
  );
}

/** What the chips above the list narrow it to. */
export type ChatFilter = "all" | "attention" | "working";

export function matchesFilter(row: ChatRowData, filter: ChatFilter): boolean {
  switch (filter) {
    case "attention":
      return row.badge === "attention" || row.badge === "danger";
    case "working":
      return row.badge === "online";
    default:
      return true;
  }
}

export type ChatSection = { title: string; rows: Array<ChatRowData> };

const DAY_TITLES = ["Pinned", "Today", "Yesterday", "Previous 7 days", "Older"];

/** Pinned chats, then the rest by calendar day in the phone's time zone. Keeps the given order; skips empty sections. */
export function sectionChatRows(rows: Array<ChatRowData>, now = Date.now()): Array<ChatSection> {
  const today = new Date(now);
  const daysAgo = (days: number) => new Date(today.getFullYear(), today.getMonth(), today.getDate() - days).getTime();
  const starts = [daysAgo(0), daysAgo(1), daysAgo(7)];
  const sections = DAY_TITLES.map((title): ChatSection => ({ title, rows: [] }));
  for (const row of rows) {
    const day = starts.findIndex((start) => row.chat.updatedAt >= start);
    sections[row.pinned ? 0 : day === -1 ? sections.length - 1 : day + 1].rows.push(row);
  }
  return sections.filter((section) => section.rows.length > 0);
}
