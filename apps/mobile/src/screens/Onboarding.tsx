import { useState } from "react";
import { Platform } from "nitro-ui-core";
import { Keyboard, Text, TextInput, View, useKeyboardInset, useSafeAreaInsets } from "nitro-ui-renderer";
import { ArgosError, pair } from "../lib/argos";
import { parsePairingInput } from "../lib/pairing";
import { saveConnection } from "../lib/storage";
import type { StoredConnection } from "../lib/storage";
import { Mark } from "../ui/ListParts";
import { Button } from "../ui/Pressable";
import { colors, radius, size, space, typography } from "../ui/theme";

type Props = { onPaired: (connection: StoredConnection, token: string) => void };

export function Onboarding({ onPaired }: Props) {
  const [step, setStep] = useState<"welcome" | "connect">("welcome");
  return step === "welcome" ? <Welcome onContinue={() => setStep("connect")} /> : <Connect onPaired={onPaired} />;
}

function Welcome({ onContinue }: { onContinue: () => void }) {
  const insets = useSafeAreaInsets();
  return (
    <View
      layout={{
        flex: 1,
        paddingTop: insets.top + space.xxl,
        paddingBottom: insets.bottom + space.xl,
        paddingHorizontal: space.xl,
        justifyContent: "space-between",
      }}
      style={{ background: colors.background }}
    >
      <View layout={{ flex: 1, justifyContent: "center" }}>
        <Mark width={size.mark.hero} />
        <Text {...typography.display} fontWeight="bold" color={colors.text} layout={{ marginTop: space.lg }}>
          Argos
        </Text>
        <Text {...typography.title} color={colors.textMuted} layout={{ marginTop: space.md }}>
          Your agent, in your pocket. It runs on your own Argos server; this app is the window into it.
        </Text>
      </View>
      <View layout={{ gap: space.md }}>
        <Step index={1} text="On your server, run argos-daemon pair" />
        <Step index={2} text="Enter the address and code it prints" />
        <View layout={{ height: space.md }} />
        <Button label="Connect to a server" onPress={onContinue} />
      </View>
    </View>
  );
}

function Step({ index, text }: { index: number; text: string }) {
  return (
    <View layout={{ flexDirection: "row", alignItems: "center", gap: space.md }}>
      <View
        layout={{ width: 28, height: 28, justifyContent: "center", alignItems: "center" }}
        style={{ cornerRadius: radius.pill, background: colors.surfaceRaised }}
      >
        <Text {...typography.subhead} fontWeight="semibold" color={colors.accent}>
          {String(index)}
        </Text>
      </View>
      <Text {...typography.body} color={colors.text} layout={{ flexShrink: 1 }}>
        {text}
      </Text>
    </View>
  );
}

function Connect({ onPaired }: Props) {
  const insets = useSafeAreaInsets();
  const keyboardInset = useKeyboardInset();
  const [address, setAddress] = useState("");
  const [code, setCode] = useState("");
  const [pairing, setPairing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    if (pairing) {
      return;
    }
    const parsed = parsePairingInput(address, code);
    if (!parsed.ok) {
      setError(parsed.message);
      return;
    }
    setError(null);
    setPairing(true);
    Keyboard.dismiss();
    try {
      const platform = Platform.OS;
      const result = await pair(parsed.value.origin, parsed.value.credential, {
        name: platform === "android" ? "Android phone" : "iPhone",
        platform,
        clientKind: "mobile",
      });
      const connection: StoredConnection = {
        origin: parsed.value.origin,
        sessionId: result.sessionId,
        serverName: result.server.name,
        environmentId: result.server.environmentId,
        pairedAt: Date.now(),
      };
      await saveConnection(connection, result.sessionToken);
      onPaired(connection, result.sessionToken);
    } catch (error_) {
      setError(error_ instanceof ArgosError ? error_.message : "Pairing failed. Try again.");
      setPairing(false);
    }
  }

  return (
    <View
      layout={{
        flex: 1,
        paddingTop: insets.top + space.xxl,
        paddingBottom: insets.bottom + keyboardInset + space.xl,
        paddingHorizontal: space.xl,
        justifyContent: "space-between",
      }}
      style={{ background: colors.background }}
    >
      <View layout={{ gap: space.lg }}>
        <View layout={{ gap: space.sm, marginBottom: space.sm }}>
          <Text {...typography.largeTitle} fontWeight="bold" color={colors.text}>
            Connect your server
          </Text>
          <Text {...typography.body} color={colors.textMuted}>
            Run argos-daemon pair on the machine running Argos. It prints an address and a one-time code.
          </Text>
        </View>

        <Field
          label="Server address"
          placeholder="192.168.1.20:9527"
          onChange={(text) => {
            setAddress(text);
            setError(null);
          }}
        />
        <Field
          label="Pairing code"
          placeholder="K7QD-M2XP"
          onChange={(text) => {
            setCode(text);
            setError(null);
          }}
        />
        {error ? (
          <Text {...typography.callout} color={colors.danger}>
            {error}
          </Text>
        ) : (
          <Text {...typography.subhead} color={colors.textFaint}>
            You can also paste a full ARGOS1 code into the address field.
          </Text>
        )}
      </View>
      <Button label={pairing ? "Pairing…" : "Pair this phone"} onPress={() => void submit()} disabled={pairing} />
    </View>
  );
}

function Field({
  label,
  placeholder,
  onChange,
}: {
  label: string;
  placeholder: string;
  onChange: (text: string) => void;
}) {
  return (
    <View layout={{ gap: space.sm }}>
      <Text {...typography.subhead} fontWeight="medium" color={colors.textMuted}>
        {label}
      </Text>
      <View
        layout={{ height: size.field, paddingHorizontal: space.lg, justifyContent: "center", borderWidth: 1 }}
        style={{ cornerRadius: radius.md, background: colors.inputField, borderColor: colors.inputField }}
      >
        <TextInput
          defaultValue=""
          placeholder={placeholder}
          onTextChanged={(change) => onChange(change.text)}
          layout={{ height: size.field - 2 }}
        />
      </View>
    </View>
  );
}
