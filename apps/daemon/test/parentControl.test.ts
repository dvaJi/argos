import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "bun:test";
import { PARENT_CONTROL_ENV, watchParentControl } from "../src/lifecycle";

describe("watchParentControl", () => {
  const env = { [PARENT_CONTROL_ENV]: "stdin" };

  it("does nothing unless the parent opted in", () => {
    const shutdown = vi.fn(async () => undefined);
    expect(watchParentControl(shutdown, new PassThrough(), {})).toBe(false);
  });

  it("shuts down when the parent asks, even across chunk boundaries", () => {
    const input = new PassThrough();
    const shutdown = vi.fn(async () => undefined);
    expect(watchParentControl(shutdown, input, env)).toBe(true);

    input.write("noise\r\nshut");
    expect(shutdown).not.toHaveBeenCalled();
    input.write("down\n");
    expect(shutdown).toHaveBeenCalledWith("parent requested shutdown");
  });

  it("shuts down when the parent's end of the pipe closes", async () => {
    const input = new PassThrough();
    const shutdown = vi.fn(async () => undefined);
    watchParentControl(shutdown, input, env);

    input.end();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(shutdown).toHaveBeenCalledWith("parent process exited");
  });
});
