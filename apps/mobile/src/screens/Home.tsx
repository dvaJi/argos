import { createBottomTabNavigator } from "nitro-ui-navigation";
import { ICONS } from "../ui/Icon";
import { colors } from "../ui/theme";
import { ChatsScreen } from "./Chats";
import { ProjectsScreen } from "./Projects";
import type { Tabs } from "./routes";
import { SettingsScreen } from "./settings/Settings";

const Tab = createBottomTabNavigator<Tabs>();

/** The app's three top-level places, behind the native tab bar. Everything else opens over them. */
export function HomeScreen() {
  return (
    <Tab.Navigator
      initialRouteName="Chats"
      screenOptions={{
        tabBarActiveTintColor: colors.text,
        tabBarInactiveTintColor: colors.textMuted,
        tabBarBackgroundColor: colors.surface,
        tabBarActiveIndicatorColor: colors.tabIndicator,
      }}
    >
      <Tab.Screen name="Chats" component={ChatsScreen} options={{ tabBarIcon: ICONS.message }} />
      <Tab.Screen name="Projects" component={ProjectsScreen} options={{ tabBarIcon: ICONS.folder }} />
      <Tab.Screen name="Settings" component={SettingsScreen} options={{ tabBarIcon: ICONS.settings }} />
    </Tab.Navigator>
  );
}
