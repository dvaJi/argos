import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { createStackNavigator, NavigationContainer } from "nitro-ui-navigation";
import { Appearance, View } from "nitro-ui-renderer";
import { ArgosClient } from "./lib/argos";
import { ServerProvider } from "./lib/server";
import { clearConnection, loadConnection, loadToken } from "./lib/storage";
import type { StoredConnection } from "./lib/storage";
import { ChatScreen } from "./screens/Chat";
import { AddProjectScreen } from "./screens/AddProject";
import { AutomationsScreen } from "./screens/Automations";
import { ChangesScreen } from "./screens/Changes";
import { DiffScreen } from "./screens/Diff";
import { FilesScreen } from "./screens/Files";
import { FileViewScreen } from "./screens/FileView";
import { TerminalScreen } from "./screens/Terminal";
import { ChatsScreen } from "./screens/Chats";
import { ConnectionScreen } from "./screens/Connection";
import { ModelScreen } from "./screens/Model";
import { NotificationsScreen } from "./screens/Notifications";
import { Onboarding } from "./screens/Onboarding";
import { ProjectScreen } from "./screens/Project";
import { ProjectsScreen } from "./screens/Projects";
import { SearchScreen } from "./screens/Search";
import { WorkspaceScreen } from "./screens/Workspace";
import { AcpAgentsScreen } from "./screens/settings/AcpAgents";
import { ArgosAgentScreen, ArgosAgentsScreen } from "./screens/settings/ArgosAgents";
import { AddMcpServerScreen, McpServerScreen, McpServersScreen } from "./screens/settings/McpServers";
import { AddProviderScreen, ProviderScreen, ProvidersScreen } from "./screens/settings/Providers";
import { ServerScreen } from "./screens/settings/Server";
import { SettingsScreen } from "./screens/settings/Settings";
import { SkillScreen, SkillsScreen } from "./screens/settings/Skills";
import type { Routes } from "./screens/routes";
import { colors } from "./ui/theme";

type Session = { connection: StoredConnection; token: string };

const Stack = createStackNavigator<Routes>();

export function App() {
  // The prototype is dark-only; native inputs follow the forced scheme too.
  useEffect(() => Appearance.setColorScheme("dark"), []);

  // MMKV reads are synchronous; only the Keystore token needs an async load.
  const [storedConnection] = useState(loadConnection);
  const [session, setSession] = useState<Session | null | undefined>(storedConnection ? undefined : null);

  useEffect(() => {
    if (!storedConnection) {
      return;
    }
    loadToken()
      .then((token) => setSession(token ? { connection: storedConnection, token } : null))
      .catch(() => setSession(null));
  }, [storedConnection]);

  const client = useMemo(() => (session ? new ArgosClient(session.connection.origin, session.token) : null), [session]);

  const signOut = useCallback(
    async (revokeOnServer: boolean) => {
      if (revokeOnServer && session) {
        // Best effort: the session also expires server-side, and can be revoked from the server.
        fetch(`${session.connection.origin}/api/v1/sessions/${encodeURIComponent(session.connection.sessionId)}`, {
          method: "DELETE",
          headers: { Authorization: `Bearer ${session.token}` },
        }).catch((error: unknown) => console.warn("[signOut] revoke request failed", error));
      }
      await clearConnection().catch((error: unknown) => console.warn("[signOut] clearConnection failed", error));
      setSession(null);
    },
    [session],
  );

  if (session === undefined) {
    return <View layout={{ flex: 1 }} style={{ background: colors.background }} />;
  }
  if (!session || !client) {
    return <Onboarding onPaired={(connection, token) => setSession({ connection, token })} />;
  }
  return (
    <ServerProvider client={client} connection={session.connection} onDisconnect={() => void signOut(true)}>
      <RevocationWatcher client={client} onRevoked={() => void signOut(false)} />
      <NavigationContainer>
        <Stack.Navigator initialRouteName="Chats" screenOptions={{ headerShown: false }}>
          <Stack.Screen name="Chats" component={ChatsScreen} />
          <Stack.Screen name="Chat" component={ChatScreen} />
          <Stack.Screen name="Projects" component={ProjectsScreen} />
          <Stack.Screen name="Project" component={ProjectScreen} />
          <Stack.Screen name="AddProject" component={AddProjectScreen} />
          <Stack.Screen name="Connection" component={ConnectionScreen} />
          <Stack.Screen name="Model" component={ModelScreen} />
          <Stack.Screen name="Search" component={SearchScreen} />
          <Stack.Screen name="Changes" component={ChangesScreen} />
          <Stack.Screen name="Diff" component={DiffScreen} />
          <Stack.Screen name="Files" component={FilesScreen} />
          <Stack.Screen name="FileView" component={FileViewScreen} />
          <Stack.Screen name="Terminal" component={TerminalScreen} />
          <Stack.Screen name="Automations" component={AutomationsScreen} />
          <Stack.Screen name="Notifications" component={NotificationsScreen} />
          <Stack.Screen name="Workspace" component={WorkspaceScreen} />
          <Stack.Screen name="Settings" component={SettingsScreen} />
          <Stack.Screen name="Providers" component={ProvidersScreen} />
          <Stack.Screen name="Provider" component={ProviderScreen} />
          <Stack.Screen name="AddProvider" component={AddProviderScreen} />
          <Stack.Screen name="ArgosAgents" component={ArgosAgentsScreen} />
          <Stack.Screen name="ArgosAgent" component={ArgosAgentScreen} />
          <Stack.Screen name="AcpAgents" component={AcpAgentsScreen} />
          <Stack.Screen name="McpServers" component={McpServersScreen} />
          <Stack.Screen name="McpServer" component={McpServerScreen} />
          <Stack.Screen name="AddMcpServer" component={AddMcpServerScreen} />
          <Stack.Screen name="Skills" component={SkillsScreen} />
          <Stack.Screen name="Skill" component={SkillScreen} />
          <Stack.Screen name="Server" component={ServerScreen} />
        </Stack.Navigator>
      </NavigationContainer>
    </ServerProvider>
  );
}

/** Returns to onboarding when the server revokes this device's session. */
function RevocationWatcher({ client, onRevoked }: { client: ArgosClient; onRevoked: () => void }) {
  const status = useSyncExternalStore(client.subscribeStatus, client.getStatus);
  useEffect(() => {
    if (status === "revoked") {
      onRevoked();
    }
  }, [status, onRevoked]);
  return null;
}
