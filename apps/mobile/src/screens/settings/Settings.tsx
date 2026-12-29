import { useServer } from "../../lib/server";
import { SettingsPage, SettingsRow, SettingsSection } from "../../ui/SettingsPage";
import { useHomeNavigation } from "../useHomeNavigation";

/** Everything about the paired server that can be set up from the phone. */
export function SettingsScreen() {
  const { stack: navigation } = useHomeNavigation<"Settings">();
  const { connection } = useServer();
  return (
    <SettingsPage title="Settings" subtitle={connection.serverName}>
      <SettingsSection title="Models and agents">
        <SettingsRow
          icon="box"
          title="Providers"
          detail="API keys and the models chats can use"
          onPress={() => navigation.push("Providers")}
        />
        <SettingsRow
          icon="chart"
          title="Usage"
          detail="Plan limits, cost and tokens"
          onPress={() => navigation.push("Usage")}
        />
        <SettingsRow
          icon="bot"
          title="Argos agents"
          detail="Instructions, default model and MCP servers"
          onPress={() => navigation.push("ArgosAgents")}
        />
        <SettingsRow
          icon="terminal"
          title="ACP agents"
          detail="Claude Code, Codex, OpenCode and more"
          onPress={() => navigation.push("AcpAgents")}
        />
      </SettingsSection>
      <SettingsSection title="Tools">
        <SettingsRow
          icon="wrench"
          title="MCP servers"
          detail="Extra tools for agents"
          onPress={() => navigation.push("McpServers")}
        />
        <SettingsRow
          icon="file"
          title="Skills"
          detail="Instructions agents load when they need them"
          onPress={() => navigation.push("Skills")}
        />
        <SettingsRow
          icon="zap"
          title="Automations"
          detail="Scheduled tasks and triggers"
          onPress={() => navigation.push("Automations")}
        />
      </SettingsSection>
      <SettingsSection title="Server and phone">
        <SettingsRow
          icon="gauge"
          title="Server"
          detail="Updates, runtimes and plugins"
          onPress={() => navigation.push("Server")}
        />
        <SettingsRow
          icon="message"
          title="Notifications"
          detail="Alerts through the ntfy app"
          onPress={() => navigation.push("Notifications")}
        />
        <SettingsRow
          icon="globe"
          title="Connection"
          detail="Status, and disconnecting this phone"
          onPress={() => navigation.push("Connection")}
        />
      </SettingsSection>
    </SettingsPage>
  );
}
