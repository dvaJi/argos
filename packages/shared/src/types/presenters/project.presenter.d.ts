import type { EnvironmentSummary, Project } from "../agent-interface";

export interface IProjectPresenter {
  getProjects(): Promise<Array<Project>>;
  getRecentProjects(limit?: number): Promise<Array<Project>>;
  getEnvironments(): Promise<Array<EnvironmentSummary>>;
  pathExists(path: string): Promise<boolean>;
  openDirectory(path: string): Promise<void>;
  selectDirectory(): Promise<string | null>;
}
