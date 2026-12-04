# Plan — Add project (clone / folder / new)

## Shared

- `packages/shared/src/repositoryInput.ts`: `parseRepositoryInput` (`owner/repo`, GitHub page/clone/ssh URLs, other
  https/ssh/scp-like URLs; rejects local paths, `ext::`/`file://`, leading dashes), `repositoryFolderName`,
  `isValidProjectFolderName`, `projectFolderNameFromTitle`. Web-safe, used by UI previews and daemon validation.

## Daemon

- `apps/daemon/src/project/projectImport.ts` with an injectable `CommandRunner` (tests use a fake):
  - `defaultCommandRunner`: non-interactive env (`GIT_TERMINAL_PROMPT=0`, ssh `BatchMode` unless the user set
    `core.sshCommand`), Unix process group / Windows `taskkill /T` on timeout, settles after a grace period even if
    orphaned helpers keep the pipes open.
  - `getSourceControlStatus` (`git --version`, `gh api user`), `suggestProjectsRoot`.
  - `listGithubRepositories` (`gh repo list` / `gh search repos`, mapped to one shape).
  - `cloneRepository`: per-target in-process lock, atomic `mkdir` reservation (only a folder this request created is
    removed on failure), `gh repo clone` for GitHub when `gh` is authenticated, else `git clone --`; both with
    `protocol.ext.allow=never`; an existing clone of the same repo is added as-is.
  - `createProject`, `assertExistingDirectory`.
- Routes in `project.routes.ts` + catalog; handlers in `daemonDispatcher`. Clone/create/add write a project settings
  row; `project.listRecent` merges settings rows with session dirs.
- `websocket-bridge.ts`: 11-minute timeout for `project.cloneRepository`.

## UI

- `ProjectClient`: `sourceControlStatus`, `listGithubRepositories`, `cloneRepository`, `createProject`, `addExisting`.
- `components/projects/AddProjectDialog.tsx`: tabs Clone / Existing folder / New project. Body mounts per open;
  results arriving after a tab or the dialog unmounts are ignored.
- `NewThreadPage`: project menu entries open the dialog on a tab; on add → `selectProjectFolder` + `fetchProjects`.
- `FolderPicker`: export `FolderPickerBody`; remove the now-unused `FolderPickerDialog`.
