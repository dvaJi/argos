import { describe, expect, it } from "bun:test";
import { createProviderDriverRegistry } from "../src/host/providerDrivers";

describe("provider driver registry", () => {
  const sessions: Record<string, { providerId: string } | undefined> = {
    acpSession: { providerId: "acp" },
    llmSession: { providerId: "openrouter" },
    // A provider id that collides with an Object prototype key must not resolve to it.
    trickySession: { providerId: "toString" },
  };
  const registry = createProviderDriverRegistry({
    getSession: async (sessionId) => sessions[sessionId],
    drivers: {
      acp: { port: "acp-port", capabilities: { compact: false } },
      pi: { port: "pi-port", capabilities: { compact: true } },
    },
    fallback: "pi",
  });

  it("routes ACP sessions to the ACP driver and everything else to the fallback", async () => {
    expect((await registry.driverFor("acpSession")).port).toBe("acp-port");
    expect((await registry.driverFor("llmSession")).port).toBe("pi-port");
    expect((await registry.driverFor("trickySession")).port).toBe("pi-port");
    expect((await registry.driverFor("missing")).port).toBe("pi-port");
  });

  it("exposes capabilities per driver", async () => {
    expect((await registry.driverFor("acpSession")).capabilities.compact).toBe(false);
    expect((await registry.driverFor("llmSession")).capabilities.compact).toBe(true);
  });
});
