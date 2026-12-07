import { useCallback, useEffect, useRef, useState } from "react";
import { Text, View } from "nitro-ui-renderer";
import type { TextInputRef } from "nitro-ui-renderer";
import { browseFolder, projectKey } from "../lib/projects";
import type { FolderListing } from "../lib/projects";
import { useServer } from "../lib/server";
import { Field } from "./Field";
import { Icon } from "./Icon";
import { Button, Pressable } from "./Pressable";
import { Pill } from "./ScreenHeader";
import { colors, radius, size, space, typography } from "./theme";

/** Rows drawn at once; a folder with more asks for a typed path. */
const MAX_ROWS = 300;

/**
 * Walks folders on the server, like the desktop folder picker: type a path or step through
 * subfolders, then confirm the folder on screen. Starts at `initialPath`, else the server home.
 */
export function FolderBrowser({
  initialPath,
  confirmLabel,
  busy = false,
  onConfirm,
}: {
  initialPath?: string;
  confirmLabel: string;
  busy?: boolean;
  onConfirm: (path: string) => void;
}) {
  const { client } = useServer();
  const [listing, setListing] = useState<FolderListing | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [draft, setDraft] = useState(initialPath ?? "");
  const pathRef = useRef<TextInputRef>(null);
  // Only the latest request may update the screen.
  const requestRef = useRef(0);

  const browse = useCallback(
    async (path?: string) => {
      const request = ++requestRef.current;
      setLoading(true);
      setError(null);
      try {
        const next = await browseFolder(client, path);
        if (request !== requestRef.current) {
          return;
        }
        // The server shows home for a path it can't open; say so instead of jumping silently.
        const asked = path?.trim() ?? "";
        const fellBack =
          asked !== "" && asked !== "~" && projectKey(next.path) === projectKey(next.home) && !sameFolder(asked, next);
        setNotice(fellBack ? `Couldn't open ${asked}. Showing your home folder.` : null);
        setListing(next);
        setDraft(next.path);
        pathRef.current?.setText(next.path);
      } catch (error_) {
        if (request === requestRef.current) {
          setError(error_ instanceof Error ? error_.message : "Couldn't read this folder.");
        }
      }
      if (request === requestRef.current) {
        setLoading(false);
      }
    },
    [client],
  );

  // Only the starting folder: later moves go through `browse`.
  const startRef = useRef(initialPath);
  useEffect(() => {
    void browse(startRef.current);
  }, [browse]);

  const typed = draft.trim();
  const canOpenTyped = typed !== "" && (!listing || projectKey(typed) !== projectKey(listing.path));
  const folders = listing?.folders ?? [];

  return (
    <View layout={{ gap: space.md }}>
      <Field
        label="Folder on the server"
        defaultValue={initialPath ?? ""}
        placeholder={listing?.home ?? "/home/me"}
        inputRef={pathRef}
        hint={notice}
        onChange={setDraft}
      />
      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: space.sm }}>
        {canOpenTyped ? <Pill label="Open path" active onPress={() => void browse(typed)} /> : null}
        <Pill label="Home" disabled={!listing} onPress={() => listing && void browse(listing.home)} />
        <Pill
          label="Up one level"
          disabled={!listing?.parent}
          onPress={() => listing?.parent && void browse(listing.parent)}
        />
      </View>

      {/* Above the list, which can run long: the folder on screen is the one confirmed. */}
      <Button
        label={confirmLabel}
        disabled={busy || loading || !listing}
        onPress={() => listing && onConfirm(listing.path)}
      />
      <View
        layout={{ borderWidth: 1, paddingVertical: space.xs }}
        style={{ cornerRadius: radius.md, background: colors.surface, borderColor: colors.border }}
      >
        {error ? (
          <Placeholder text={error} color={colors.danger} />
        ) : !listing ? (
          <Placeholder text="Loading…" />
        ) : folders.length === 0 ? (
          <Placeholder text={loading ? "Loading…" : "No folders inside."} />
        ) : (
          folders
            .slice(0, MAX_ROWS)
            .map((folder) => (
              <FolderRow
                key={folder.path}
                name={folder.name}
                disabled={loading}
                onPress={() => void browse(folder.path)}
              />
            ))
        )}
        {folders.length > MAX_ROWS ? (
          <Placeholder text={`${folders.length - MAX_ROWS} more. Type a path to go straight there.`} />
        ) : null}
      </View>
    </View>
  );
}

/** True when the typed path names the listed folder itself (a relative path, a trailing slash). */
function sameFolder(asked: string, listing: FolderListing): boolean {
  const key = projectKey(asked);
  const listed = projectKey(listing.path);
  return key === listed || listed.endsWith(`/${key}`);
}

function FolderRow({ name, disabled, onPress }: { name: string; disabled: boolean; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      layout={{
        paddingHorizontal: space.md,
        paddingVertical: space.md,
        flexDirection: "row",
        alignItems: "center",
        gap: space.md,
      }}
    >
      <Icon name="folder" size={size.icon.md} color={colors.link} />
      <Text {...typography.callout} color={colors.text} numberOfLines={1} layout={{ flex: 1 }}>
        {name}
      </Text>
      <Icon name="chevronRight" size={size.icon.sm} color={colors.textFaint} />
    </Pressable>
  );
}

function Placeholder({ text, color = colors.textFaint }: { text: string; color?: string }) {
  return (
    <Text {...typography.subhead} color={color} layout={{ paddingHorizontal: space.md, paddingVertical: space.md }}>
      {text}
    </Text>
  );
}
