import { useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "@iconify/react";
import { Button } from "#shadcn/components/ui/button";
import { Input } from "#shadcn/components/ui/input";
import { Label } from "#shadcn/components/ui/label";
import { Switch } from "#shadcn/components/ui/switch";
import { ScrollArea } from "#shadcn/components/ui/scroll-area";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "#shadcn/components/ui/tabs";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "#shadcn/components/ui/dialog";
import { createProjectClient } from "#api/ProjectClient";
import type { GithubRepository, SourceControlStatus } from "@argos/shared-contracts/routes";
import {
  isValidProjectFolderName,
  parseRepositoryInput,
  projectFolderNameFromTitle,
} from "@argos/shared/repositoryInput";
import FolderPicker, { FolderPickerBody } from "#/components/FolderPicker";

/**
 * "Add project" (t3code-style): clone from GitHub / a git URL, add an existing
 * folder, or create a new empty project. Everything runs on the daemon host,
 * which may be a different machine than this window.
 */

export type AddProjectTab = "clone" | "folder" | "new";

interface AddProjectDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called with the project path once it exists and is registered. */
  onAdded: (path: string) => void;
  initialTab?: AddProjectTab;
  /** Starting folder for the "Existing folder" browser. */
  initialFolderPath?: string;
}

const projectClient = createProjectClient();

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

const joinPath = (parent: string, name: string) => {
  const separator = parent.includes("\\") && !parent.includes("/") ? "\\" : "/";
  return `${parent.replace(/[/\\]+$/, "")}${separator}${name}`;
};

/** Own repositories are fetched once per window; `gh repo list` is slow-ish. */
let ownRepositoriesCache: Promise<GithubRepository[]> | null = null;
const loadOwnRepositories = () => {
  ownRepositoriesCache ??= projectClient.listGithubRepositories().catch((error) => {
    ownRepositoriesCache = null;
    throw error;
  });
  return ownRepositoriesCache;
};

export function AddProjectDialog(props: AddProjectDialogProps) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="sm:max-w-[560px]" data-testid="add-project-dialog">
        <DialogHeader>
          <DialogTitle>Add project</DialogTitle>
          <DialogDescription>Clone a repository, open a folder, or start a new project.</DialogDescription>
        </DialogHeader>
        {/* Mounted per open so each opening starts fresh on the requested tab. */}
        {props.open && <AddProjectBody key={props.initialTab ?? "clone"} {...props} />}
      </DialogContent>
    </Dialog>
  );
}

function AddProjectBody({ onOpenChange, onAdded, initialTab = "clone", initialFolderPath }: AddProjectDialogProps) {
  const [tab, setTab] = useState<AddProjectTab>(initialTab);
  const [status, setStatus] = useState<SourceControlStatus | null>(null);
  const [parentDir, setParentDir] = useState("");

  useEffect(() => {
    let cancelled = false;
    projectClient
      .sourceControlStatus()
      .then((next) => {
        if (cancelled) return;
        setStatus(next);
        setParentDir((current) => current || next.projectsRoot);
      })
      .catch((error) => console.warn("[AddProject] source control status failed:", error));
    return () => {
      cancelled = true;
    };
  }, []);

  const finish = (path: string) => {
    onAdded(path);
    onOpenChange(false);
  };

  return (
    <Tabs className="min-w-0" value={tab} onValueChange={(value) => setTab(value as AddProjectTab)}>
      <TabsList className="w-full">
        <TabsTrigger value="clone" className="flex-1 gap-1.5 text-xs">
          <Icon icon="lucide:github" className="h-3.5 w-3.5" /> Clone
        </TabsTrigger>
        <TabsTrigger value="folder" className="flex-1 gap-1.5 text-xs">
          <Icon icon="lucide:folder-open" className="h-3.5 w-3.5" /> Existing folder
        </TabsTrigger>
        <TabsTrigger value="new" className="flex-1 gap-1.5 text-xs">
          <Icon icon="lucide:folder-plus" className="h-3.5 w-3.5" /> New project
        </TabsTrigger>
      </TabsList>
      <TabsContent value="clone" className="min-w-0 pt-3">
        {tab === "clone" && (
          <CloneTab status={status} parentDir={parentDir} onParentDirChange={setParentDir} onDone={finish} />
        )}
      </TabsContent>
      <TabsContent value="folder" className="min-w-0 pt-3">
        {tab === "folder" && (
          <ExistingFolderTab
            initialPath={initialFolderPath || status?.projectsRoot}
            onCancel={() => onOpenChange(false)}
            onDone={finish}
          />
        )}
      </TabsContent>
      <TabsContent value="new" className="min-w-0 pt-3">
        {tab === "new" && (
          <NewProjectTab status={status} parentDir={parentDir} onParentDirChange={setParentDir} onDone={finish} />
        )}
      </TabsContent>
    </Tabs>
  );
}

// ---- shared bits ----

function LocationFields(props: {
  parentDir: string;
  onParentDirChange: (path: string) => void;
  folderName: string;
  onFolderNameChange: (name: string) => void;
  disabled: boolean;
}) {
  const nameValid = isValidProjectFolderName(props.folderName.trim());
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <Label className="text-xs">Location</Label>
        <FolderPicker
          value={props.parentDir}
          onChange={props.onParentDirChange}
          placeholder="Choose a parent folder"
          confirmLabel="Use this folder"
          className="h-8 w-full text-xs"
          disabled={props.disabled}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label className="text-xs" htmlFor="add-project-folder-name">
          Folder name
        </Label>
        <Input
          id="add-project-folder-name"
          value={props.folderName}
          onChange={(event) => props.onFolderNameChange(event.target.value)}
          className="h-8 text-xs"
          spellCheck={false}
          autoComplete="off"
          disabled={props.disabled}
          aria-invalid={props.folderName.length > 0 && !nameValid}
        />
        {props.parentDir && props.folderName && nameValid && (
          <span className="truncate font-mono text-[11px] text-muted-foreground">
            {joinPath(props.parentDir, props.folderName.trim())}
          </span>
        )}
      </div>
    </div>
  );
}

function ErrorLine({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <div className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive">
      {error}
    </div>
  );
}

// ---- clone ----

interface CloneSelection {
  /** What the daemon clones: `owner/repo` or a clone URL. */
  repository: string;
  title: string;
  description: string | null;
  isPrivate: boolean;
}

function CloneTab(props: {
  status: SourceControlStatus | null;
  parentDir: string;
  onParentDirChange: (path: string) => void;
  onDone: (path: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [selection, setSelection] = useState<CloneSelection | null>(null);
  const [folderName, setFolderName] = useState("");
  const [cloning, setCloning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const select = (next: CloneSelection) => {
    setSelection(next);
    setFolderName(parseRepositoryInput(next.repository)?.folderName ?? "");
    setError(null);
  };

  const clone = async () => {
    if (!selection) return;
    setCloning(true);
    setError(null);
    try {
      const result = await projectClient.cloneRepository({
        repository: selection.repository,
        parentDir: props.parentDir,
        folderName: folderName.trim(),
      });
      props.onDone(result.path);
    } catch (cloneError) {
      setError(errorMessage(cloneError));
      setCloning(false);
    }
  };

  if (selection) {
    const canClone = Boolean(props.parentDir) && isValidProjectFolderName(folderName.trim()) && !cloning;
    return (
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (canClone) void clone();
        }}
      >
        <RepositoryRow
          icon={
            selection.repository.includes("://") || selection.repository.includes("@") ? "lucide:link" : "lucide:github"
          }
          title={selection.title}
          description={selection.description}
          isPrivate={selection.isPrivate}
        />
        <LocationFields
          parentDir={props.parentDir}
          onParentDirChange={props.onParentDirChange}
          folderName={folderName}
          onFolderNameChange={setFolderName}
          disabled={cloning}
        />
        <ErrorLine error={error} />
        <div className="flex items-center justify-end gap-2">
          {cloning && (
            <span className="mr-auto text-xs text-muted-foreground">Cloning… large repositories take a while.</span>
          )}
          <Button type="button" variant="ghost" size="sm" disabled={cloning} onClick={() => setSelection(null)}>
            Back
          </Button>
          <Button type="submit" size="sm" disabled={!canClone} data-testid="add-project-clone-submit">
            {cloning ? (
              <Icon icon="lucide:loader-circle" className="mr-1 h-4 w-4 animate-spin" />
            ) : (
              <Icon icon="lucide:download" className="mr-1 h-4 w-4" />
            )}
            Clone
          </Button>
        </div>
      </form>
    );
  }

  return <RepositorySearch status={props.status} query={query} onQueryChange={setQuery} onSelect={select} />;
}

function RepositorySearch(props: {
  status: SourceControlStatus | null;
  query: string;
  onQueryChange: (query: string) => void;
  onSelect: (selection: CloneSelection) => void;
}) {
  const { status, query } = props;
  const ghReady = status?.gh.authenticated ?? false;
  const [ownRepositories, setOwnRepositories] = useState<GithubRepository[] | null>(null);
  const [search, setSearch] = useState<{ query: string; results: GithubRepository[] } | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const timer = setTimeout(() => inputRef.current?.focus(), 30);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!ghReady) return;
    let cancelled = false;
    loadOwnRepositories()
      .then((repositories) => !cancelled && setOwnRepositories(repositories))
      .catch((error) => !cancelled && setListError(errorMessage(error)));
    return () => {
      cancelled = true;
    };
  }, [ghReady]);

  const trimmed = query.trim();
  const parsed = useMemo(() => parseRepositoryInput(trimmed), [trimmed]);
  const searchQuery = ghReady && trimmed.length >= 2 && !parsed && !trimmed.includes("://") ? trimmed : "";

  useEffect(() => {
    if (!searchQuery) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      projectClient
        .listGithubRepositories(searchQuery)
        .catch(() => [] as GithubRepository[])
        .then((results) => !cancelled && setSearch({ query: searchQuery, results }));
    }, 400);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [searchQuery]);

  const loadingOwn = ghReady && ownRepositories === null && !listError;
  const searching = Boolean(searchQuery) && search?.query !== searchQuery;
  const searchResults = searchQuery && search?.query === searchQuery ? search.results : [];
  const needle = trimmed.toLowerCase();
  const ownMatches = (ownRepositories ?? []).filter(
    (repository) =>
      !needle ||
      repository.nameWithOwner.toLowerCase().includes(needle) ||
      (repository.description ?? "").toLowerCase().includes(needle),
  );
  const ownNames = new Set((ownRepositories ?? []).map((repository) => repository.nameWithOwner.toLowerCase()));
  const otherMatches = searchResults.filter((repository) => !ownNames.has(repository.nameWithOwner.toLowerCase()));

  const pickRepository = (repository: GithubRepository) =>
    props.onSelect({
      repository: repository.nameWithOwner,
      title: repository.nameWithOwner,
      description: repository.description,
      isPrivate: repository.isPrivate,
    });

  const pickParsed = () => {
    if (!parsed) return;
    props.onSelect({
      repository: parsed.kind === "github" ? parsed.nameWithOwner : parsed.cloneUrl,
      title: parsed.kind === "github" ? parsed.nameWithOwner : parsed.cloneUrl,
      description: parsed.kind === "github" ? "GitHub repository" : "Git repository",
      isPrivate: false,
    });
  };

  const firstMatch = ownMatches[0] ?? otherMatches[0];

  return (
    <div className="flex flex-col gap-2">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (parsed) pickParsed();
          else if (firstMatch) pickRepository(firstMatch);
        }}
      >
        <Input
          ref={inputRef}
          value={query}
          onChange={(event) => props.onQueryChange(event.target.value)}
          placeholder={
            ghReady ? "Search your repositories, or paste owner/repo or a git URL" : "owner/repo or a git URL"
          }
          className="h-9 text-sm"
          spellCheck={false}
          autoComplete="off"
          data-testid="add-project-repository-input"
        />
      </form>

      {status && !ghReady && (
        <div className="rounded-md border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          {status.gh.installed ? (
            <>
              Sign in to the GitHub CLI on the daemon host (<code className="font-mono">gh auth login</code>) to browse
              and clone your repositories, including private ones.
            </>
          ) : (
            <>
              Install the GitHub CLI (<code className="font-mono">gh</code>) on the daemon host to browse your
              repositories. Public repositories can still be cloned by URL or owner/repo.
            </>
          )}
          {!status.git && <div className="mt-1 text-destructive">git was not found on the daemon host.</div>}
        </div>
      )}

      <ScrollArea className="rounded-md border" style={{ height: "17rem" }}>
        <div className="w-full min-w-0 py-1">
          {parsed && (
            <ResultGroup label="Repository">
              <RepositoryButton
                icon={parsed.kind === "github" ? "lucide:github" : "lucide:link"}
                title={parsed.kind === "github" ? parsed.nameWithOwner : parsed.cloneUrl}
                description={parsed.kind === "github" ? "Clone from GitHub" : "Clone from URL"}
                onClick={pickParsed}
                testId="add-project-parsed-repository"
              />
            </ResultGroup>
          )}
          {ghReady && (
            <ResultGroup label={status?.gh.login ? `Your repositories (${status.gh.login})` : "Your repositories"}>
              {loadingOwn && ownRepositories === null ? (
                <LoadingRow label="Loading repositories…" />
              ) : listError ? (
                <div className="px-3 py-1.5 text-xs text-destructive">{listError}</div>
              ) : ownMatches.length === 0 ? (
                <div className="px-3 py-1.5 text-xs text-muted-foreground">No matching repositories.</div>
              ) : (
                ownMatches
                  .slice(0, 50)
                  .map((repository) => (
                    <RepositoryButton
                      key={repository.nameWithOwner}
                      icon="lucide:github"
                      title={repository.nameWithOwner}
                      description={repository.description}
                      isPrivate={repository.isPrivate}
                      isFork={repository.isFork}
                      onClick={() => pickRepository(repository)}
                    />
                  ))
              )}
            </ResultGroup>
          )}
          {searchQuery && (
            <ResultGroup label="On GitHub">
              {searching ? (
                <LoadingRow label="Searching GitHub…" />
              ) : otherMatches.length === 0 ? (
                <div className="px-3 py-1.5 text-xs text-muted-foreground">No other results.</div>
              ) : (
                otherMatches.map((repository) => (
                  <RepositoryButton
                    key={repository.nameWithOwner}
                    icon="lucide:github"
                    title={repository.nameWithOwner}
                    description={repository.description}
                    isPrivate={repository.isPrivate}
                    isFork={repository.isFork}
                    onClick={() => pickRepository(repository)}
                  />
                ))
              )}
            </ResultGroup>
          )}
          {!parsed && !ghReady && (
            <div className="px-3 py-6 text-center text-xs text-muted-foreground">
              {status ? "Paste a repository to clone." : <LoadingRow label="Checking git and GitHub CLI…" />}
            </div>
          )}
        </div>
      </ScrollArea>
    </div>
  );
}

function ResultGroup({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="pb-1">
      <div className="px-3 pt-1.5 pb-1 text-[11px] font-medium text-muted-foreground">{label}</div>
      {children}
    </div>
  );
}

function LoadingRow({ label }: { label: string }) {
  return (
    <div className="flex items-center justify-center gap-2 px-3 py-1.5 text-xs text-muted-foreground">
      <Icon icon="lucide:loader-circle" className="h-3.5 w-3.5 animate-spin" /> {label}
    </div>
  );
}

function RepositoryRow(props: { icon: string; title: string; description: string | null; isPrivate?: boolean }) {
  return (
    <div className="flex items-center gap-2 rounded-md border px-3 py-2">
      <Icon icon={props.icon} className="h-4 w-4 shrink-0 text-muted-foreground" />
      <div className="flex min-w-0 flex-col">
        <span className="flex items-center gap-1.5 truncate text-sm">
          {props.title}
          {props.isPrivate && <Icon icon="lucide:lock" className="h-3 w-3 text-muted-foreground" />}
        </span>
        {props.description && <span className="truncate text-xs text-muted-foreground">{props.description}</span>}
      </div>
    </div>
  );
}

function RepositoryButton(props: {
  icon: string;
  title: string;
  description: string | null;
  isPrivate?: boolean;
  isFork?: boolean;
  onClick: () => void;
  testId?: string;
}) {
  return (
    <button
      type="button"
      className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
      onClick={props.onClick}
      title={props.title}
      data-testid={props.testId}
    >
      <Icon icon={props.icon} className="h-4 w-4 shrink-0 text-muted-foreground" />
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="flex items-center gap-1.5 truncate text-xs">
          <span className="truncate">{props.title}</span>
          {props.isPrivate && <Icon icon="lucide:lock" className="h-3 w-3 shrink-0 text-muted-foreground" />}
          {props.isFork && <Icon icon="lucide:git-fork" className="h-3 w-3 shrink-0 text-muted-foreground" />}
        </span>
        {props.description && <span className="truncate text-[11px] text-muted-foreground">{props.description}</span>}
      </div>
    </button>
  );
}

// ---- existing folder ----

function ExistingFolderTab(props: { initialPath?: string; onCancel: () => void; onDone: (path: string) => void }) {
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  return (
    <div className="flex flex-col gap-2">
      <FolderPickerBody
        initialPath={props.initialPath}
        confirmLabel={adding ? "Adding…" : "Add project"}
        maxHeight="17rem"
        autoFocus
        onCancel={props.onCancel}
        onConfirm={(path) => {
          if (!path || adding) return;
          setAdding(true);
          setError(null);
          projectClient
            .addExisting(path)
            .then(props.onDone)
            .catch((addError) => {
              setError(errorMessage(addError));
              setAdding(false);
            });
        }}
      />
      <ErrorLine error={error} />
    </div>
  );
}

// ---- new project ----

function NewProjectTab(props: {
  status: SourceControlStatus | null;
  parentDir: string;
  onParentDirChange: (path: string) => void;
  onDone: (path: string) => void;
}) {
  const [name, setName] = useState("");
  const [folderName, setFolderName] = useState("");
  const [folderNameEdited, setFolderNameEdited] = useState(false);
  const [initGit, setInitGit] = useState(true);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const timer = setTimeout(() => inputRef.current?.focus(), 30);
    return () => clearTimeout(timer);
  }, []);

  const effectiveFolderName = folderNameEdited ? folderName : projectFolderNameFromTitle(name);
  const canCreate = Boolean(props.parentDir) && isValidProjectFolderName(effectiveFolderName.trim()) && !creating;

  const create = async () => {
    setCreating(true);
    setError(null);
    try {
      const path = await projectClient.createProject({
        parentDir: props.parentDir,
        folderName: effectiveFolderName.trim(),
        initGit: initGit && (props.status?.git ?? true),
      });
      props.onDone(path);
    } catch (createError) {
      setError(errorMessage(createError));
      setCreating(false);
    }
  };

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (canCreate) void create();
      }}
    >
      <div className="flex flex-col gap-1.5">
        <Label className="text-xs" htmlFor="add-project-name">
          Project name
        </Label>
        <Input
          id="add-project-name"
          ref={inputRef}
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="my-new-app"
          className="h-9 text-sm"
          autoComplete="off"
          disabled={creating}
        />
      </div>
      <LocationFields
        parentDir={props.parentDir}
        onParentDirChange={props.onParentDirChange}
        folderName={effectiveFolderName}
        onFolderNameChange={(next) => {
          setFolderNameEdited(true);
          setFolderName(next);
        }}
        disabled={creating}
      />
      <label className="flex items-center gap-2 text-xs">
        <Switch
          size="sm"
          checked={initGit && (props.status?.git ?? true)}
          onCheckedChange={setInitGit}
          disabled={creating || props.status?.git === false}
        />
        Initialize a git repository
      </label>
      <ErrorLine error={error} />
      <div className="flex justify-end">
        <Button type="submit" size="sm" disabled={!canCreate}>
          {creating ? (
            <Icon icon="lucide:loader-circle" className="mr-1 h-4 w-4 animate-spin" />
          ) : (
            <Icon icon="lucide:folder-plus" className="mr-1 h-4 w-4" />
          )}
          Create project
        </Button>
      </div>
    </form>
  );
}
