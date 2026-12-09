import { describe, expect, it } from "bun:test";
import { PROJECT_DIR_PLACEHOLDER, substituteProjectDir, usesProjectDir } from "@argos/shared/mcpProjectScope";
import { convertMcpConfigToAcpFormat } from "@argos/acp-runtime/protocol/mcpConfigConverter";
import type { MCPServerConfig } from "@argos/shared/presenter";

const repomix = {
  command: "npx",
  args: ["-y", "repomix@1.19.0", "--mcp", "--sandbox", PROJECT_DIR_PLACEHOLDER],
  env: {},
  descriptions: "",
  icons: "📦",
  autoApprove: ["read"],
  enabled: true,
  type: "stdio",
} as MCPServerConfig;

describe("project-scoped MCP args", () => {
  it("substitutes the project folder, and refuses when there is none", () => {
    expect(usesProjectDir(repomix.args)).toBe(true);
    expect(substituteProjectDir(repomix.args, "/work/app")?.at(-1)).toBe("/work/app");
    expect(substituteProjectDir(repomix.args, "  ")).toBeNull();
    expect(substituteProjectDir(["-y", "other"], null)).toEqual(["-y", "other"]);
  });

  it("scopes a project server to the ACP session's project, or leaves it out", () => {
    const scoped = convertMcpConfigToAcpFormat("repomix", repomix, { projectDir: "/work/app" });
    expect(scoped && "command" in scoped ? scoped.args : null).toEqual([
      "-y",
      "repomix@1.19.0",
      "--mcp",
      "--sandbox",
      "/work/app",
    ]);
    expect(convertMcpConfigToAcpFormat("repomix", repomix)).toBeNull();
  });
});
