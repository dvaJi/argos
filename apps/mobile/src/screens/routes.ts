import type { StackNavigationProp } from "nitro-ui-navigation";

export type Routes = {
  Chats: undefined;
  /** `sessionId: null` starts a new chat, in `projectDir` when given (for open chats it only labels the header). */
  Chat: { sessionId: string | null; title?: string; agentName?: string; projectDir?: string | null };
  Projects: undefined;
  Project: { path: string; name?: string };
  AddProject: undefined;
  Connection: undefined;
};

export type ScreenNavigation<Name extends keyof Routes> = StackNavigationProp<Routes, Name>;
