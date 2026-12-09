import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "bun:test";
import { systemTarCommand } from "@argos/backend-core/runtime/systemTar";

describe("systemTarCommand", () => {
  it("uses PATH tar off Windows", () => {
    expect(systemTarCommand({}, "linux")).toBe("tar");
    expect(systemTarCommand({}, "darwin")).toBe("tar");
  });

  it("pins the System32 bsdtar on Windows, never a GNU tar from PATH", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "argos-systar-"));
    try {
      const systemTar = path.win32.join(root, "System32", "tar.exe");
      fs.mkdirSync(path.join(root, "System32"), { recursive: true });
      fs.writeFileSync(systemTar, "");
      expect(systemTarCommand({ SystemRoot: root, PATH: String.raw`C:\Program Files\Git\usr\bin` }, "win32")).toBe(
        systemTar,
      );
      // No bsdtar (very old Windows): fall back to PATH rather than fail outright.
      expect(systemTarCommand({ SystemRoot: path.join(root, "missing") }, "win32")).toBe("tar");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
