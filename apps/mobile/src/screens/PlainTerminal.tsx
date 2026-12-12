import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigation, useRoute } from "nitro-ui-navigation";
import { ListDataSource, List, Text, TextInput, View, useKeyboardInset, useSafeAreaInsets } from "nitro-ui-renderer";
import type { ListRenderers, TextInputRef } from "nitro-ui-renderer";
import { useServer } from "../lib/server";
import {
  applyOutput,
  attachTerminal,
  base64ToBytes,
  createTerminal,
  decodeUtf8,
  EMPTY_TERMINAL,
  INTERRUPT,
  killTerminal,
  sendTerminalInput,
  TERMINAL_EVENTS,
} from "../lib/terminal";
import type { TerminalText } from "../lib/terminal";
import { fileName } from "../lib/workspace";
import { Icon } from "../ui/Icon";
import { Pressable } from "../ui/Pressable";
import { Pill, ScreenHeader } from "../ui/ScreenHeader";
import { colors, radius, size, space, typography } from "../ui/theme";
import type { Routes, ScreenNavigation } from "./routes";

type Rows = { line: { text: string } };

type Session =
  | { state: "starting" }
  | { state: "failed"; message: string }
  | { state: "running"; terminalId: string; shell: string }
  | { state: "exited"; terminalId: string; shell: string; exitCode: number | null };

/** Keys a phone keyboard lacks: up (previous command), tab completion, Ctrl+C. */
const KEYS: Array<{ label: string; data: string }> = [
  { label: "Ctrl+C", data: INTERRUPT },
  { label: "Tab", data: "\t" },
  { label: "↑", data: "\u001b[A" },
  { label: "↓", data: "\u001b[B" },
  { label: "Esc", data: "\u001b" },
];

/**
 * A shell in the project folder on the server, as plain text (no colors or full-screen
 * programs). Used where the WebView terminal isn't available (iOS). The shell ends when you
 * leave this screen.
 */
export function PlainTerminalScreen() {
  const insets = useSafeAreaInsets();
  const keyboardInset = useKeyboardInset();
  const navigation = useNavigation<ScreenNavigation<"Terminal">>();
  const route = useRoute<{ key: string; name: "Terminal"; params: Routes["Terminal"] }>();
  const { cwd, name } = route.params;
  const { client } = useServer();
  const [session, setSession] = useState<Session>({ state: "starting" });
  const [screen, setScreen] = useState<TerminalText>(EMPTY_TERMINAL);
  const [error, setError] = useState<string | null>(null);
  // Only read when sending, so typing doesn't redraw the screen.
  const draftRef = useRef("");
  const inputRef = useRef<TextInputRef>(null);

  useEffect(() => {
    let terminalId: string | null = null;
    let closed = false;
    // Output events can arrive before the scrollback: hold them until it's applied.
    let lastSeq: number | null = null;
    let early: Array<{ seq: number; data: string }> = [];
    let pending: Uint8Array = new Uint8Array(0);

    const write = (data: string) => {
      const bytes = base64ToBytes(data);
      const joined = new Uint8Array(pending.length + bytes.length);
      joined.set(pending);
      joined.set(bytes, pending.length);
      const decoded = decodeUtf8(joined);
      pending = decoded.pending;
      if (decoded.text) {
        setScreen((current) => applyOutput(current, decoded.text));
      }
    };

    const unsubscribe = client.subscribe(TERMINAL_EVENTS);
    const offEvents = client.onEvent((event, payload) => {
      if (!payload || payload.terminalId !== terminalId) {
        return;
      }
      if (event === "terminal.output") {
        if (lastSeq === null) {
          early.push({ seq: payload.seq, data: payload.data });
        } else if (payload.seq > lastSeq) {
          lastSeq = payload.seq;
          write(payload.data);
        }
      } else if (event === "terminal.exit") {
        setSession((current) =>
          current.state === "running" ? { ...current, state: "exited", exitCode: payload.exitCode ?? null } : current,
        );
      }
    });

    (async () => {
      const created = await createTerminal(client, cwd);
      terminalId = created.terminalId;
      if (closed) {
        await killTerminal(client, created.terminalId);
        return;
      }
      setSession({ state: "running", terminalId: created.terminalId, shell: created.shell });
      const attached = await attachTerminal(client, created.terminalId);
      write(attached.buffer);
      lastSeq = attached.seq;
      for (const event of early.sort((a, b) => a.seq - b.seq)) {
        if (event.seq > attached.seq) {
          lastSeq = event.seq;
          write(event.data);
        }
      }
      early = [];
    })().catch((error_: unknown) =>
      setSession({
        state: "failed",
        message: error_ instanceof Error ? error_.message : "Couldn't start a shell on the server.",
      }),
    );

    return () => {
      closed = true;
      offEvents();
      unsubscribe();
      if (terminalId) {
        killTerminal(client, terminalId).catch((error_: unknown) => console.warn("[terminal] kill failed", error_));
      }
    };
  }, [client, cwd]);

  const terminalId = session.state === "running" ? session.terminalId : null;

  function send(data: string) {
    if (!terminalId) {
      return;
    }
    setError(null);
    sendTerminalInput(client, terminalId, data).catch((error_: unknown) =>
      setError(error_ instanceof Error ? error_.message : "Couldn't send that to the shell."),
    );
  }

  function submit() {
    send(`${draftRef.current}\r`);
    inputRef.current?.setText("");
    draftRef.current = "";
  }

  const rows = useMemo(() => [...screen.lines, screen.partial], [screen]);
  const dataSource = useMemo(
    () => new ListDataSource<Rows>({ isContentEqualByType: { line: (a, b) => a.data.text === b.data.text } }),
    [],
  );
  useEffect(() => () => dataSource.release(), [dataSource]);
  useEffect(() => {
    dataSource.replaceData(rows.map((text, index) => ({ key: String(index), type: "line" as const, data: { text } })));
  }, [dataSource, rows]);
  const renderers = useMemo<ListRenderers<Rows>>(
    () => ({
      line: ({ item }) => (
        <Text {...typography.code} color={colors.codeText} layout={{ paddingHorizontal: space.md }}>
          {item.data.text || " "}
        </Text>
      ),
    }),
    [],
  );
  const lastKey = String(rows.length - 1);

  const status =
    session.state === "starting"
      ? "Starting a shell…"
      : session.state === "failed"
        ? session.message
        : session.state === "exited"
          ? `The shell ended${session.exitCode === null ? "" : ` (exit code ${session.exitCode})`}.`
          : null;

  return (
    <View layout={{ flex: 1 }} style={{ background: colors.codeBlock }}>
      <ScreenHeader
        title={name ?? fileName(cwd)}
        subtitle={session.state === "running" || session.state === "exited" ? `${session.shell} · ${cwd}` : cwd}
        onBack={() => navigation.goBack()}
      />
      <List
        dataSource={dataSource}
        renderers={renderers}
        anchorItem={{ type: "line", key: lastKey, alignment: 1 }}
        contentPadding={{ top: space.sm, bottom: space.sm }}
        layout={{ flex: 1 }}
      />
      {status || error ? (
        <Text
          {...typography.subhead}
          color={session.state === "failed" || error ? colors.danger : colors.textMuted}
          layout={{ paddingHorizontal: space.lg, paddingVertical: space.sm }}
        >
          {error ?? status ?? ""}
        </Text>
      ) : null}
      <View
        layout={{
          paddingHorizontal: space.md,
          paddingTop: space.sm,
          paddingBottom: insets.bottom + keyboardInset + space.sm,
          gap: space.sm,
        }}
        style={{ background: colors.background }}
      >
        <View layout={{ flexDirection: "row", gap: space.sm }}>
          {KEYS.map((key) => (
            <Pill key={key.label} label={key.label} disabled={!terminalId} onPress={() => send(key.data)} />
          ))}
        </View>
        <View
          layout={{
            flexDirection: "row",
            alignItems: "center",
            minHeight: size.composer,
            paddingLeft: space.lg,
            paddingRight: 7,
            gap: space.sm,
            borderWidth: 1,
          }}
          style={{ cornerRadius: radius.pill, background: colors.surface, borderColor: colors.border }}
        >
          <Text {...typography.code} color={colors.textFaint}>
            $
          </Text>
          <TextInput
            ref={inputRef}
            defaultValue=""
            placeholder={terminalId ? "Command" : "Waiting for the shell"}
            onTextChanged={(change) => {
              draftRef.current = change.text;
            }}
            layout={{ flex: 1, height: size.composer - 6 }}
          />
          <Pressable
            onPress={submit}
            disabled={!terminalId}
            layout={{
              width: size.iconButton,
              height: size.iconButton,
              justifyContent: "center",
              alignItems: "center",
            }}
            style={{ cornerRadius: radius.pill, background: terminalId ? colors.accent : colors.surfaceRaised }}
          >
            <Icon name="arrowUp" size={size.icon.md} color={terminalId ? colors.accentText : colors.textFaint} />
          </Pressable>
        </View>
      </View>
    </View>
  );
}
