import { describe, expect, it } from "bun:test";
import { systemTarCommand } from "@argos/backend-core/runtime/systemTar";

describe("systemTarCommand", () => {
  it("uses PATH tar off Windows", () => {
    expect(systemTarCommand({}, "linux")).toBe("tar");
    expect(systemTarCommand({}, "darwin")).toBe("tar");
  });

  it("pins the System32 bsdtar on Windows, never a GNU tar from PATH", () => {
    const env = { SystemRoot: String.raw`C:\Windows`, PATH: String.raw`C:\Program Files\Git\usr\bin` };
    const systemTar = String.raw`C:\Windows\System32\tar.exe`;
    expect(systemTarCommand(env, "win32", (file) => file === systemTar)).toBe(systemTar);
    expect(systemTarCommand(env, "win32", () => false)).toBe("tar");
  });
});
