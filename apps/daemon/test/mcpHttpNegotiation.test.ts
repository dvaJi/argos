import { describe, expect, test } from "bun:test";
import { McpClient } from "@argos/mcp-runtime";
import type { McpHostPorts } from "@argos/mcp-runtime";

const ports = {
  paths: { appVersion: () => "1.0.0" },
  runtime: { initializeRuntimes: () => {} },
  proxy: { getProxyUrl: () => null },
  services: {},
  events: { broadcast: () => {} },
} as McpHostPorts;

describe("Streamable HTTP protocol negotiation", () => {
  test.each(["2026-07-28", "2025-11-25"])("lists tools using %s", async (revision) => {
    const methods: Array<string> = [];
    const authorizationHeaders: Array<string | null> = [];
    const toolRequestVersions: Array<string | null> = [];
    const modern = revision === "2026-07-28";
    const identity = { serverInfo: { name: "fixture", version: "1.0.0" }, capabilities: { tools: {} } };
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        if (request.method !== "POST") return new Response(null, { status: 405 });
        const { method, id } = (await request.json()) as { method: string; id?: number };
        methods.push(method);
        authorizationHeaders.push(request.headers.get("Authorization"));
        if (method.startsWith("tools/")) toolRequestVersions.push(request.headers.get("MCP-Protocol-Version"));
        const reply = (result: object) =>
          Response.json({
            jsonrpc: "2.0",
            id,
            result:
              modern && method !== "server/discover"
                ? { resultType: "complete", ttlMs: 0, cacheScope: "private", ...result }
                : result,
          });
        if (method === "server/discover" && modern) {
          return reply({ ...identity, supportedVersions: [revision] });
        }
        if (method === "initialize" && !modern) {
          return reply({ ...identity, protocolVersion: revision });
        }
        if (method === "notifications/initialized" && !modern) return new Response(null, { status: 202 });
        if (method === "tools/list") {
          return reply({ tools: [{ name: "sample", inputSchema: { type: "object" } }] });
        }
        if (method === "tools/call") {
          return reply({ content: [{ type: "text", text: "sample result" }] });
        }
        return Response.json({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } });
      },
    });
    const client = new McpClient(
      "fixture",
      {
        type: "http",
        baseUrl: new URL("/mcp", server.url).href,
        customHeaders: { Authorization: "Bearer fixture-token" },
      },
      ports,
    );
    const previousFetch = globalThis.fetch;
    // The Bun suite shares globals with tests that mock fetch.
    globalThis.fetch = Bun.fetch;
    try {
      expect(await client.listTools()).toMatchObject([{ name: "sample" }]);
      expect(await client.callTool("sample", {})).toMatchObject({ content: [{ text: "sample result" }] });
      expect(methods[0]).toBe("server/discover");
      expect(methods.includes("initialize")).toBe(!modern);
      expect(authorizationHeaders).toEqual(methods.map(() => "Bearer fixture-token"));
      expect(toolRequestVersions).toEqual([revision, revision]);
    } finally {
      globalThis.fetch = previousFetch;
      await client.disconnect();
      await server.stop(true);
    }
  });
});
