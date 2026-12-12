import { useEffect, useState } from "react";
import { ArtifactWebView } from "app-webview";
import { useNavigation, useRoute } from "nitro-ui-navigation";
import { Platform } from "nitro-ui-core";
import { ScrollView, ScrollViewContent, Text, View, useKeyboardInset, useSafeAreaInsets } from "nitro-ui-renderer";
import { copyText, openUrl, readClipboardText } from "../lib/device";
import { useServer } from "../lib/server";
import { loadTerminalFontSize, loadTerminalShells, saveTerminalFontSize, saveTerminalShells } from "../lib/storage";
import { fileName } from "../lib/workspace";
import { INITIAL_TERMINAL_STATE, TerminalController } from "../terminal/controller";
import { TERMINAL_CONFIG_PLACEHOLDER, TERMINAL_PAGE_HTML } from "../terminal/page.gen";
import { DEFAULT_FONT_SIZE } from "../terminal/protocol";
import { Icon } from "../ui/Icon";
import { Pressable } from "../ui/Pressable";
import { Pill, ScreenHeader } from "../ui/ScreenHeader";
import { colors, size, space, typography } from "../ui/theme";
import { PlainTerminalScreen } from "./PlainTerminal";
import type { Routes, ScreenNavigation } from "./routes";

/** The WebView terminal (xterm.js) on Android; the plain-text screen elsewhere. */
export function TerminalScreen() {
  return Platform.OS === "android" ? <XtermTerminalScreen /> : <PlainTerminalScreen />;
}

/** The page with the app's colors and the saved text size. */
function pageHtml(fontSize: number): string {
  const config = { fontSize, background: colors.codeBlock, foreground: colors.codeText, accent: colors.accent };
  const variables = [
    `--bg:${colors.codeBlock}`,
    `--bar:${colors.background}`,
    `--key:${colors.surface}`,
    `--border:${colors.border}`,
    `--fg:${colors.text}`,
    `--accent:${colors.accent}`,
  ].join(";");
  return TERMINAL_PAGE_HTML.replace(TERMINAL_CONFIG_PLACEHOLDER, () =>
    JSON.stringify(config).replaceAll("<", String.raw`<`),
  ).replace("</head>", () => `<style>:root{${variables}}</style></head>`);
}

/**
 * Shells in the project folder on the server, shown by xterm.js in a WebView. Shells keep
 * running after you leave; tabs switch between them.
 */
function XtermTerminalScreen() {
  const insets = useSafeAreaInsets();
  const keyboardInset = useKeyboardInset();
  const navigation = useNavigation<ScreenNavigation<"Terminal">>();
  const route = useRoute<{ key: string; name: "Terminal"; params: Routes["Terminal"] }>();
  const { cwd, name } = route.params;
  const { client, connection } = useServer();
  const [state, setState] = useState(INITIAL_TERMINAL_STATE);
  const [controller] = useState(
    () =>
      new TerminalController({
        client,
        cwd,
        onChange: setState,
        openUrl,
        copyText,
        readClipboard: readClipboardText,
        saveFontSize: saveTerminalFontSize,
        ownedShells: {
          load: () => loadTerminalShells(connection.environmentId),
          save: (ids) => saveTerminalShells(connection.environmentId, ids),
        },
      }),
  );
  useEffect(() => () => controller.dispose(), [controller]);
  // Built once: a new html string would reload the page and lose the screen.
  const [html] = useState(() => pageHtml(loadTerminalFontSize() ?? DEFAULT_FONT_SIZE));

  const { shells, activeId, status, error, pageReady } = state;
  const active = shells.find((shell) => shell.terminalId === activeId) ?? null;
  const notice =
    error ??
    status ??
    (active?.exited ? `The shell ended${active.exitCode === null ? "" : ` (exit code ${active.exitCode})`}.` : null);

  const closeActive = async () => {
    if (active && (await controller.close(active.terminalId))) {
      navigation.goBack();
    }
  };

  return (
    <View layout={{ flex: 1 }} style={{ background: colors.codeBlock }}>
      <ScreenHeader
        title={name ?? fileName(cwd)}
        subtitle={active ? `${fileName(active.shell)} · ${cwd}` : cwd}
        onBack={() => navigation.goBack()}
        trailing={
          active ? (
            <Pressable
              onPress={() => void closeActive()}
              layout={{
                width: size.iconButton,
                height: size.iconButton,
                justifyContent: "center",
                alignItems: "center",
              }}
            >
              <Icon name="close" size={size.icon.md} color={colors.textMuted} />
            </Pressable>
          ) : null
        }
      />
      <ScrollView layout={{ flex: 0, flexDirection: "row" }} showsHorizontalScrollIndicator={false}>
        <ScrollViewContent
          layout={{
            flexShrink: 0,
            flexDirection: "row",
            gap: space.sm,
            paddingHorizontal: space.md,
            paddingBottom: space.sm,
          }}
        >
          {shells.map((shell, index) => (
            <Pill
              key={shell.terminalId}
              label={`${index + 1} · ${fileName(shell.shell)}${shell.exited ? " (ended)" : ""}`}
              active={shell.terminalId === activeId}
              onPress={() => controller.select(shell.terminalId)}
            />
          ))}
          <Pill label="+ New" disabled={!pageReady} onPress={() => void controller.newShell()} />
        </ScrollViewContent>
      </ScrollView>
      {notice ? (
        <Text
          {...typography.subhead}
          color={error ? colors.danger : colors.textMuted}
          layout={{ paddingHorizontal: space.lg, paddingBottom: space.sm }}
        >
          {notice}
        </Text>
      ) : null}
      <View layout={{ flex: 1, paddingBottom: insets.bottom + keyboardInset }}>
        <ArtifactWebView
          ref={controller.setView}
          html={html}
          messaging
          rawKeyboard
          onMessage={controller.handleMessage}
          linkHandling="external"
          layout={{ flex: 1 }}
        />
      </View>
    </View>
  );
}
