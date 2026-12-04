# Add project: clone from GitHub, open a folder, or create a new project

## User need

The only way to add a project was "Open Folder" in the New Thread project menu, and the result was not remembered
until a thread used it. t3code lets you add a project from the command palette, including cloning a GitHub repository
by searching your own repositories or pasting `owner/repo` / a URL.

## Goal

An **Add project** dialog (New Thread → project menu → _Clone repository…_, _Open Folder…_, _New Project…_) with three
tabs:

1. **Clone**: search the signed-in user's GitHub repositories (and GitHub at large), or paste `owner/repo`, a GitHub
   page URL, or any https/ssh clone URL. Pick a location and folder name, then clone.
2. **Existing folder**: browse the daemon host's filesystem and add a folder.
3. **New project**: name, location, optional `git init`.

## Behaviour

- Everything runs on the **daemon host**, which may be a different machine (mini PC, paired devices). The location
  browser uses `workspace.browseDirectory`, not the desktop-native picker.
- `project.sourceControlStatus` reports whether `git` and `gh` are available and authenticated on the daemon host, and
  suggests a parent folder: the parent of the most recently used project, else `~/Projects`/`~/code`/…, else home.
- Without an authenticated `gh`, the Clone tab explains how to sign in. Pasting a URL or `owner/repo` still works for
  public repositories.
- GitHub repositories are cloned with `gh repo clone` when `gh` is authenticated, so private repositories work without
  `gh auth setup-git`. Other URLs use `git clone -- <url> <target>`. Both run with `-c protocol.ext.allow=never`, and
  with prompts disabled (`GIT_TERMINAL_PROMPT=0`, ssh `BatchMode` unless the user configured `core.sshCommand`).
  Clones time out after 10 minutes; the WebSocket bridge waits 11.
- If the target folder already holds a clone of the same repository, it is added as-is. A non-empty unrelated folder
  is refused. A failed clone removes the folder it created.
- Clone, create and add-folder write a `daemon_project_settings` row. `project.listRecent` merges those rows (not
  archived, still on disk) with session project dirs, so added projects persist across reloads before any thread uses
  them.

## Routes

`project.sourceControlStatus`, `project.listGithubRepositories { query?, limit? }`,
`project.cloneRepository { repository, parentDir, folderName }`, `project.create { parentDir, folderName, initGit }`,
`project.addExisting { path }`. Daemon-only. Logic lives in `apps/daemon/src/project/projectImport.ts`. Input parsing
lives in `packages/shared/src/repositoryInput.ts`.
