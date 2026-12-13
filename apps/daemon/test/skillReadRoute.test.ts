import { expect, it } from "bun:test";
import { createDaemonDispatcher } from "../src/dispatch/daemonDispatcher";

type Ports = Parameters<typeof createDaemonDispatcher>;

/** A port this route must not touch. */
function unused<T extends object>(): T {
  return new Proxy<Partial<T>>({}, {}) as T;
}

it("skills.readSkillFile returns the skill's text", async () => {
  const presenter: Pick<Ports[6]["presenter"], "readSkillFile"> = { readSkillFile: async (name) => `# ${name}` };
  const dispatch = createDaemonDispatcher(
    unused<Ports[0]>(),
    unused<Ports[1]>(),
    unused<Ports[2]>(),
    unused<Ports[3]>(),
    unused<Ports[4]>(),
    unused<Ports[5]>(),
    { presenter: { ...unused<Ports[6]["presenter"]>(), ...presenter } },
  );

  expect(await dispatch("skills.readSkillFile", { name: "demo" })).toEqual({ content: "# demo" });
});
