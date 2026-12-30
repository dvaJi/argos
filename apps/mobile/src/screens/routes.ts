import type { StackNavigationProp } from "nitro-ui-navigation";
import type { Artifact } from "../lib/artifacts";
import type { ModelChoice } from "../lib/models";
import type { Skill } from "../lib/settings/skills";
import type { Notice } from "../lib/settings/useSettings";
import type { GitChange } from "../lib/workspace";
import type { WorkspaceSectionId } from "../workspace/types";

/** The bottom tabs, inside the stack's `Home` screen. */
export type Tabs = {
  Chats: undefined;
  Projects: undefined;
  Settings: undefined;
};

export type Routes = {
  Home: undefined;
  /** `sessionId: null` starts a new chat, in `projectDir` when given (for open chats it only labels the header). */
  Chat: {
    sessionId: string | null;
    title?: string;
    agentName?: string;
    projectDir?: string | null;
    /** Set by the Model screen: the pick for a new chat, or the one an open chat just switched to. */
    model?: ModelChoice | null;
  };
  Project: { path: string; name?: string };
  AddProject: undefined;
  Connection: undefined;
  Search: undefined;
  /** `root`: the project folder (registered as a workspace on the server before reads). */
  Changes: { root: string; name?: string };
  Diff: { root: string; change: GitChange };
  /** A folder inside the project `root`; `path === root` is the project's top level. */
  Files: { root: string; path: string; name?: string };
  FileView: { root: string; path: string };
  Terminal: { cwd: string; name?: string };
  Automations: undefined;
  Notifications: undefined;
  /** `notice`: sent by the screens that add something, shown on arrival. */
  Providers: { notice?: Notice } | undefined;
  Provider: { providerId: string; name: string };
  AddProvider: undefined;
  Usage: undefined;
  ArgosAgents: undefined;
  ArgosAgent: { agentId: string; name: string };
  AcpAgents: undefined;
  McpServers: { notice?: Notice } | undefined;
  McpServer: { name: string };
  AddMcpServer: undefined;
  Skills: undefined;
  Skill: { skill: Skill };
  Server: undefined;
  /**
   * Full-screen workspace: artifacts now, with Changes/Files/Browser/Terminal as
   * future sections. `sessionId` scopes artifacts; `root` scopes the folder tools.
   */
  Workspace: {
    sessionId?: string | null;
    root?: string | null;
    section?: WorkspaceSectionId;
    artifactId?: string | null;
    /** Seed shown before the chat history loads (opened from a chat card). */
    initialArtifact?: Artifact | null;
  };
  /** `sessionId: null` picks for a new chat (Argos agents only). */
  Model: {
    sessionId: string | null;
    /** The id is a new chat's ACP draft session: switch it there, but the chat is still new. */
    draft?: boolean;
    agentType: "argos" | "acp";
    current: { providerId: string; modelId: string } | null;
    /** Picks this Argos agent's default model instead, and goes back to its settings. */
    agentId?: string;
  };
};

export type ScreenNavigation<Name extends keyof Routes> = StackNavigationProp<Routes, Name>;
