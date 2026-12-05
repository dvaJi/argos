import type { ArgosBridge } from "@argos/shared-contracts/bridge";
import {
  projectListEnvironmentsRoute,
  projectListRecentRoute,
  projectOpenDirectoryRoute,
  projectPathExistsRoute,
  projectSelectDirectoryRoute,
  projectListSettingsRoute,
  projectUpdateSettingsRoute,
  projectDescribeCheckoutsRoute,
  projectSourceControlStatusRoute,
  projectListGithubRepositoriesRoute,
  projectCloneRepositoryRoute,
  projectCreateRoute,
  projectAddExistingRoute,
} from "@argos/shared-contracts/routes";
import type { ProjectSettingsPatch } from "@argos/shared-contracts/routes";
import { getArgosBridge } from "./core";

export function createProjectClient(bridge: ArgosBridge = getArgosBridge()) {
  async function listRecent(limit: number = 20) {
    const result = await bridge.invoke(projectListRecentRoute.name, { limit });
    return result.projects;
  }

  async function listEnvironments() {
    const result = await bridge.invoke(projectListEnvironmentsRoute.name, {});
    return result.environments;
  }

  async function openDirectory(path: string) {
    return await bridge.invoke(projectOpenDirectoryRoute.name, { path });
  }

  async function selectDirectory() {
    const result = await bridge.invoke(projectSelectDirectoryRoute.name, {});
    return result.path;
  }

  async function pathExists(path: string) {
    const result = await bridge.invoke(projectPathExistsRoute.name, { path });
    return result.exists;
  }

  async function listSettings() {
    const result = await bridge.invoke(projectListSettingsRoute.name, {});
    return result.projects;
  }

  async function updateSettings(path: string, patch: ProjectSettingsPatch) {
    const result = await bridge.invoke(projectUpdateSettingsRoute.name, { path, patch });
    return result.project;
  }

  async function describeCheckouts(paths: Array<string>) {
    const result = await bridge.invoke(projectDescribeCheckoutsRoute.name, { paths });
    return result.checkouts;
  }

  async function sourceControlStatus() {
    return await bridge.invoke(projectSourceControlStatusRoute.name, {});
  }

  async function listGithubRepositories(query?: string) {
    const result = await bridge.invoke(projectListGithubRepositoriesRoute.name, query ? { query } : {});
    return result.repositories;
  }

  async function cloneRepository(input: { repository: string; parentDir: string; folderName: string }) {
    return await bridge.invoke(projectCloneRepositoryRoute.name, input);
  }

  async function createProject(input: { parentDir: string; folderName: string; initGit: boolean }) {
    const result = await bridge.invoke(projectCreateRoute.name, input);
    return result.path;
  }

  async function addExisting(path: string) {
    const result = await bridge.invoke(projectAddExistingRoute.name, { path });
    return result.path;
  }

  return {
    sourceControlStatus,
    listGithubRepositories,
    cloneRepository,
    createProject,
    addExisting,
    listSettings,
    updateSettings,
    describeCheckouts,
    listRecent,
    listEnvironments,
    openDirectory,
    selectDirectory,
    pathExists,
  };
}
