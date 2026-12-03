import type { StackNavigationProp } from "nitro-ui-navigation";

export type Routes = {
  Chats: undefined;
  /** `sessionId: null` starts a new chat. */
  Chat: { sessionId: string | null; title?: string; agentName?: string };
};

export type ScreenNavigation<Name extends keyof Routes> = StackNavigationProp<Routes, Name>;
