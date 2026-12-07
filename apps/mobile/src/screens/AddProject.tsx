import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useNavigation } from "nitro-ui-navigation";
import { ScrollView, ScrollViewContent, Text, View, useKeyboardInset, useSafeAreaInsets } from "nitro-ui-renderer";
import type { TextInputRef } from "nitro-ui-renderer";
import {
  addExistingProject,
  cloneRepository,
  createProject,
  joinPath,
  listGithubRepositories,
  repositoryFolderName,
  sourceControlStatus,
} from "../lib/projects";
import type { GithubRepository, SourceControlStatus } from "../lib/projects";
import { useServer } from "../lib/server";
import { Field } from "../ui/Field";
import { FolderBrowser } from "../ui/FolderBrowser";
import { Icon } from "../ui/Icon";
import { Button, Pressable } from "../ui/Pressable";
import { Pill, ScreenHeader } from "../ui/ScreenHeader";
import { colors, radius, size, space, typography } from "../ui/theme";
import type { ScreenNavigation } from "./routes";

type Mode = "clone" | "create" | "existing";

const MODES: Array<{ id: Mode; label: string }> = [
  { id: "clone", label: "Clone" },
  { id: "create", label: "New folder" },
  { id: "existing", label: "Existing folder" },
];

const SEARCH_DEBOUNCE_MS = 400;

/** Adds a project on the server: clone a repository, create a folder, or register one that exists. */
export function AddProjectScreen() {
  const insets = useSafeAreaInsets();
  const keyboardInset = useKeyboardInset();
  const navigation = useNavigation<ScreenNavigation<"AddProject">>();
  const { client, refreshProjects } = useServer();

  const [mode, setMode] = useState<Mode>("clone");
  const [status, setStatus] = useState<SourceControlStatus | null>(null);
  const [parentDir, setParentDir] = useState("");
  const [working, setWorking] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Stops a clone wait when the screen closes.
  const closedRef = useRef(false);
  useEffect(
    () => () => {
      closedRef.current = true;
    },
    [],
  );

  useEffect(() => {
    sourceControlStatus(client)
      .then(setStatus)
      .catch((error_: unknown) => setError(error_ instanceof Error ? error_.message : "Couldn't reach the server."));
  }, [client]);

  // The parent folder defaults to the server's suggested projects folder until edited.
  const parent = parentDir.trim() || status?.projectsRoot || "";

  async function run(action: () => Promise<string>) {
    setWorking(true);
    setError(null);
    setNotice(null);
    try {
      const path = await action();
      if (closedRef.current) {
        return;
      }
      await refreshProjects();
      navigation.replace("Project", { path });
    } catch (error_) {
      setError(error_ instanceof Error ? error_.message : "Something went wrong.");
      setNotice(null);
      setWorking(false);
    }
  }

  return (
    <View layout={{ flex: 1 }} style={{ background: colors.background }}>
      <ScreenHeader title="Add project" subtitle="On your server" onBack={() => navigation.goBack()} />
      <View layout={{ flexDirection: "row", gap: space.sm, paddingHorizontal: space.lg, paddingBottom: space.md }}>
        {MODES.map((entry) => (
          <Pill
            key={entry.id}
            label={entry.label}
            active={mode === entry.id}
            onPress={() => {
              setMode(entry.id);
              setError(null);
            }}
          />
        ))}
      </View>
      <ScrollView layout={{ flex: 1 }}>
        <ScrollViewContent
          layout={{
            paddingHorizontal: space.lg,
            paddingBottom: insets.bottom + keyboardInset + space.xl,
            gap: space.lg,
          }}
        >
          {mode === "clone" ? (
            <CloneForm
              key="clone"
              status={status}
              parent={parent}
              location={<LocationPicker parent={parent} loading={!status && !error} onChange={setParentDir} />}
              working={working}
              onSubmit={(repository, folderName) =>
                void run(() =>
                  cloneRepository(client, repository, parent, folderName, {
                    onWaiting: () => setNotice("Still cloning on the server. This screen moves on when it's done."),
                    isCancelled: () => closedRef.current,
                  }),
                )
              }
            />
          ) : mode === "create" ? (
            <CreateForm
              key="create"
              parent={parent}
              location={<LocationPicker parent={parent} loading={!status && !error} onChange={setParentDir} />}
              working={working}
              onSubmit={(folderName, initGit) => void run(() => createProject(client, parent, folderName, initGit))}
            />
          ) : (
            <FolderBrowser
              key="existing"
              confirmLabel={working ? "Adding…" : "Add this folder"}
              busy={working}
              onConfirm={(path) => void run(() => addExistingProject(client, path))}
            />
          )}

          {notice ? (
            <Text {...typography.callout} color={colors.textMuted}>
              {notice}
            </Text>
          ) : null}
          {error ? (
            <Text {...typography.callout} color={colors.danger}>
              {error}
            </Text>
          ) : null}
        </ScrollViewContent>
      </ScrollView>
    </View>
  );
}

function CloneForm({
  status,
  parent,
  location,
  working,
  onSubmit,
}: {
  status: SourceControlStatus | null;
  parent: string;
  location: ReactNode;
  working: boolean;
  onSubmit: (repository: string, folderName: string) => void;
}) {
  const { client } = useServer();
  const [repository, setRepository] = useState("");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Array<GithubRepository>>([]);
  const [searching, setSearching] = useState(false);
  const repositoryRef = useRef<TextInputRef>(null);
  const signedIn = status?.gh.authenticated === true;

  // The signed-in user's repositories, or a GitHub search once something is typed.
  useEffect(() => {
    if (!signedIn) {
      return;
    }
    let cancelled = false;
    const search = async () => {
      setSearching(true);
      let repositories: Array<GithubRepository> = [];
      try {
        repositories = await listGithubRepositories(client, query);
      } catch {
        // A failed search shows no results; typing a repository still works.
      }
      if (!cancelled) {
        setResults(repositories);
        setSearching(false);
      }
    };
    const timer = setTimeout(() => void search(), query ? SEARCH_DEBOUNCE_MS : 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [client, query, signedIn]);

  const folderName = repositoryFolderName(repository);
  const ready = Boolean(repository.trim() && folderName && parent && status?.git);

  return (
    <View layout={{ gap: space.lg }}>
      {status && !status.git ? (
        <Text {...typography.subhead} color={colors.danger}>
          Git isn't installed on the server, so it can't clone.
        </Text>
      ) : null}
      <Field
        label="Repository"
        placeholder="owner/repo or a clone URL"
        inputRef={repositoryRef}
        hint={folderName && parent ? `Clones into ${joinPath(parent, folderName)}` : null}
        onChange={setRepository}
      />
      {location}
      <Button
        label={working ? "Cloning…" : "Clone"}
        disabled={working || !ready}
        onPress={() => onSubmit(repository, folderName)}
      />

      {signedIn ? (
        <View layout={{ gap: space.sm }}>
          <Field
            label={`GitHub${status?.gh.login ? ` (${status.gh.login})` : ""}`}
            placeholder="Search repositories"
            onChange={setQuery}
          />
          {searching && results.length === 0 ? (
            <Text {...typography.subhead} color={colors.textFaint}>
              Searching…
            </Text>
          ) : null}
          {results.map((repo) => (
            <Pressable
              key={repo.nameWithOwner}
              onPress={() => {
                repositoryRef.current?.setText(repo.nameWithOwner);
                setRepository(repo.nameWithOwner);
              }}
              layout={{ paddingHorizontal: space.md, paddingVertical: space.sm, gap: 2 }}
              style={{
                cornerRadius: radius.sm,
                background: repo.nameWithOwner === repository.trim() ? colors.surfaceRaised : colors.surface,
              }}
            >
              <Text {...typography.callout} color={colors.text} numberOfLines={1}>
                {repo.isPrivate ? `${repo.nameWithOwner} · private` : repo.nameWithOwner}
              </Text>
              {repo.description ? (
                <Text {...typography.footnote} color={colors.textFaint} numberOfLines={1}>
                  {repo.description}
                </Text>
              ) : null}
            </Pressable>
          ))}
        </View>
      ) : status ? (
        <Text {...typography.footnote} color={colors.textFaint}>
          Sign in to the GitHub CLI on the server (gh auth login) to browse your repositories here.
        </Text>
      ) : null}
    </View>
  );
}

function CreateForm({
  parent,
  location,
  working,
  onSubmit,
}: {
  parent: string;
  location: ReactNode;
  working: boolean;
  onSubmit: (folderName: string, initGit: boolean) => void;
}) {
  const [name, setName] = useState("");
  const [initGit, setInitGit] = useState(true);
  const folderName = name.trim();
  return (
    <View layout={{ gap: space.lg }}>
      <Field
        label="Folder name"
        placeholder="my-project"
        hint={folderName && parent ? `Creates ${joinPath(parent, folderName)}` : null}
        onChange={setName}
      />
      <View layout={{ flexDirection: "row", gap: space.sm }}>
        <Pill label="Start a git repository" active={initGit} onPress={() => setInitGit((value) => !value)} />
      </View>
      {location}
      <Button
        label={working ? "Creating…" : "Create project"}
        disabled={working || !folderName || !parent}
        onPress={() => onSubmit(folderName, initGit)}
      />
    </View>
  );
}

/** Where a clone or new folder goes: the folder shown, and a browser to pick another. */
function LocationPicker({
  parent,
  loading,
  onChange,
}: {
  parent: string;
  loading: boolean;
  onChange: (path: string) => void;
}) {
  const [browsing, setBrowsing] = useState(false);
  return (
    <View layout={{ gap: space.sm }}>
      <Text {...typography.subhead} fontWeight="medium" color={colors.textMuted}>
        Parent folder
      </Text>
      <View
        layout={{ flexDirection: "row", alignItems: "center", gap: space.md, padding: space.md, borderWidth: 1 }}
        style={{ cornerRadius: radius.md, background: colors.surface, borderColor: colors.border }}
      >
        <Icon name="folder" size={size.icon.md} color={colors.link} />
        <Text
          {...typography.callout}
          color={parent ? colors.text : colors.textFaint}
          numberOfLines={2}
          layout={{ flex: 1 }}
        >
          {parent || (loading ? "Loading…" : "Choose a folder")}
        </Text>
        <Pill label={browsing ? "Cancel" : "Change"} onPress={() => setBrowsing((value) => !value)} />
      </View>
      {browsing ? (
        <FolderBrowser
          initialPath={parent || undefined}
          confirmLabel="Use this folder"
          onConfirm={(path) => {
            setBrowsing(false);
            onChange(path);
          }}
        />
      ) : null}
    </View>
  );
}
