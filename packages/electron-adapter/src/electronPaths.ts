import { app } from "electron";
import type { IPathResolver } from "@argos/backend-core";

export class ElectronPathResolver implements IPathResolver {
  getDataDir(): string {
    return app.getPath("userData");
  }

  getConfigDir(): string {
    return app.getPath("userData");
  }

  getCacheDir(): string {
    return app.getPath("userData");
  }

  getTempDir(): string {
    return app.getPath("temp");
  }

  getDatabasePath(): string {
    // oxlint-disable-next-line typescript/consistent-type-imports -- types the lazy require; node:path namespace typing
    // oxlint-disable-next-line typescript/consistent-type-imports -- types the lazy require; node:path namespace typing
    const { join } = require("node:path") as typeof import("node:path");
    return join(app.getPath("userData"), "argos.db");
  }

  getLogsDir(): string {
    return app.getPath("logs");
  }
}
