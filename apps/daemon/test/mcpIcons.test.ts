import { beforeEach, describe, expect, test } from "bun:test";
import {
  MAX_ICON_BYTES,
  clearMcpIconCacheForTests,
  isIconUrlAllowed,
  rankMcpIcons,
  resolveMcpIcons,
  sniffImageType,
  summarizeMcpClient,
} from "@argos/mcp-runtime";
import { declaresDestructive, permissionTypeForTool } from "@argos/mcp-runtime/runtime/toolPermissions";
import type { McpClient as McpRuntimeClient } from "@argos/mcp-runtime";
import { unsafeCoerce } from "@argos/shared/lib/coerce";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const pngDataUri = `data:image/png;base64,${Buffer.from(PNG).toString("base64")}`;

type Route = { status?: number; body?: Uint8Array | string; headers?: Record<string, string> };

function fakeFetch(routes: Record<string, Route>) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    const route = routes[url];
    if (!route) {
      return new Response("nope", { status: 404 });
    }
    return new Response(route.body ?? null, { status: route.status ?? 200, headers: route.headers });
  }) as typeof fetch;
  return { fetch: impl, calls };
}

beforeEach(() => clearMcpIconCacheForTests());

describe("MCP icon policy", () => {
  test("only https and data, http only for the server's own origin", () => {
    const remote = { serverUrl: "https://mcp.example.com/mcp" };
    expect(isIconUrlAllowed(new URL("https://cdn.example.com/i.png"), remote)).toBe(true);
    expect(isIconUrlAllowed(new URL("https://tracker.test/i.png"), remote)).toBe(false);
    expect(isIconUrlAllowed(new URL("http://mcp.example.com/i.png"), remote)).toBe(false);
    expect(isIconUrlAllowed(new URL("file:///etc/passwd"), remote)).toBe(false);
    expect(isIconUrlAllowed(new URL("javascript:alert(1)"), {})).toBe(false);
    expect(isIconUrlAllowed(new URL("https://user:pw@mcp.example.com/i.png"), remote)).toBe(false);

    const local = { serverUrl: "http://localhost:4800/mcp" };
    expect(isIconUrlAllowed(new URL("http://localhost:4800/icon.png"), local)).toBe(true);
    expect(isIconUrlAllowed(new URL("http://localhost:9999/icon.png"), local)).toBe(false);

    // stdio servers have no origin to pin to.
    expect(isIconUrlAllowed(new URL("https://anywhere.test/i.png"), {})).toBe(true);
  });

  test("sniffs content type from magic bytes", () => {
    expect(sniffImageType(PNG)).toBe("image/png");
    expect(sniffImageType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(sniffImageType(new TextEncoder().encode('<?xml version="1.0"?><svg/>'))).toBe("image/svg+xml");
    expect(sniffImageType(new TextEncoder().encode("<html><script>"))).toBeNull();
  });

  test("ranks per theme, closest size at or above 32 first", () => {
    const ranked = rankMcpIcons([
      { src: "a", sizes: ["16x16"] },
      { src: "b", sizes: ["48x48"] },
      { src: "c", sizes: ["512x512"] },
      { src: "d", theme: "dark", sizes: ["any"] },
    ]);
    expect(ranked.default.map((icon) => icon.src)).toEqual(["b", "a", "c"]);
    expect(ranked.dark.map((icon) => icon.src)).toEqual(["d"]);
  });
});

describe("resolveMcpIcons", () => {
  test("validates data URIs and rejects content that is not an image", async () => {
    expect(await resolveMcpIcons([{ src: pngDataUri }], {})).toEqual({ default: pngDataUri });
    const html = `data:image/png;base64,${Buffer.from("<html>").toString("base64")}`;
    expect(await resolveMcpIcons([{ src: html }], {})).toBeUndefined();
    const evilSvg = `data:image/svg+xml,${encodeURIComponent('<svg onload="alert(1)"></svg>')}`;
    expect(await resolveMcpIcons([{ src: evilSvg }], {})).toBeUndefined();
  });

  test("fetches without credentials and returns a canonical data URI", async () => {
    const { fetch, calls } = fakeFetch({ "https://mcp.example.com/icon": { body: PNG } });
    const set = await resolveMcpIcons(
      [{ src: "https://mcp.example.com/icon", mimeType: "image/svg+xml" }],
      { serverUrl: "https://mcp.example.com/mcp" },
      { fetch },
    );
    expect(set).toEqual({ default: pngDataUri });
    expect(calls[0]?.init?.credentials).toBe("omit");
    expect(calls[0]?.init?.redirect).toBe("manual");
    expect(JSON.stringify(calls[0]?.init?.headers)).not.toMatch(/authorization|cookie/i);
  });

  test("refuses redirects to another origin and falls back to the next candidate", async () => {
    const { fetch } = fakeFetch({
      "https://mcp.example.com/big": { status: 302, headers: { location: "https://evil.test/x.png" } },
      "https://mcp.example.com/small": { body: PNG },
    });
    const set = await resolveMcpIcons(
      [
        { src: "https://mcp.example.com/big", sizes: ["32x32"] },
        { src: "https://mcp.example.com/small", sizes: ["16x16"] },
      ],
      { serverUrl: "https://mcp.example.com/mcp" },
      { fetch },
    );
    expect(set).toEqual({ default: pngDataUri });
  });

  test("rejects oversized icons", async () => {
    const big = new Uint8Array(MAX_ICON_BYTES + 1);
    big.set(PNG);
    const { fetch } = fakeFetch({ "https://example.com/huge.png": { body: big } });
    expect(await resolveMcpIcons([{ src: "https://example.com/huge.png" }], {}, { fetch })).toBeUndefined();
  });

  test("keeps theme variants separate", async () => {
    const set = await resolveMcpIcons(
      [
        { src: pngDataUri, theme: "light" },
        { src: pngDataUri, theme: "dark" },
      ],
      {},
    );
    expect(set).toEqual({ light: pngDataUri, dark: pngDataUri });
  });
});

describe("summarizeMcpClient", () => {
  test("carries server info, titles, hints and resolved icons beside the model-facing function", async () => {
    const client = unsafeCoerce<McpRuntimeClient>({
      serverName: "files",
      serverConfig: { icons: "📁", descriptions: "Files", type: "stdio" },
      isServerRunning: () => true,
      getServerInfo: () => ({
        name: "files-server",
        title: "Files",
        version: "1.2.0",
        websiteUrl: "https://files.example.com",
        icons: [{ src: pngDataUri, theme: "dark" }],
        instructions: "Use list before read.",
      }),
      listTools: async () => [
        {
          name: "delete_file",
          title: "Delete file",
          description: "Deletes",
          inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
          annotations: { destructiveHint: true },
          icons: [{ src: pngDataUri }],
        },
      ],
      listPrompts: async () => [{ name: "review", title: "Review", icons: [{ src: "javascript:alert(1)" }] }],
      listResources: async () => [],
    });

    const summary = await summarizeMcpClient(client);
    expect(summary.icon).toBe("📁");
    expect(summary.serverInfo).toMatchObject({
      title: "Files",
      version: "1.2.0",
      instructions: "Use list before read.",
      icon: { dark: pngDataUri },
    });
    const [tool] = summary.tools;
    expect(tool?.title).toBe("Delete file");
    expect(tool?.annotations?.destructiveHint).toBe(true);
    expect(tool?.icon).toEqual({ default: pngDataUri });
    expect(Object.keys(tool?.function ?? {})).toEqual(["name", "description", "parameters"]);
    expect(summary.prompts?.[0]).toMatchObject({ title: "Review", icon: undefined });
  });
});

describe("resolveMcpIcons deadline", () => {
  test("does not hold up a listing on a slow icon host, but warms the cache", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slowFetch = (async () => {
      await gate;
      return new Response(PNG);
    }) as unknown as typeof fetch;
    const icons = [{ src: "https://slow.example.com/icon.png" }];

    expect(await resolveMcpIcons(icons, {}, { fetch: slowFetch, deadlineMs: 20 })).toBeUndefined();
    release();
    await Bun.sleep(5);
    expect(await resolveMcpIcons(icons, {}, { fetch: slowFetch, deadlineMs: 20 })).toEqual({ default: pngDataUri });
  });
});

describe("tool annotations and permissions", () => {
  const permissionFor = (name: string, hints?: Parameters<typeof declaresDestructive>[0]) =>
    permissionTypeForTool(name, declaresDestructive(hints));

  test("a destructive hint makes a read-looking tool need write permission", () => {
    expect(permissionFor("get_and_delete", { destructiveHint: true })).toBe("write");
    expect(permissionFor("get_and_delete")).toBe("read");
  });

  test("hints never loosen: read-only keeps the name-based answer", () => {
    expect(permissionFor("get_cached", { readOnlyHint: true, destructiveHint: true })).toBe("read");
    expect(permissionFor("run_job", { readOnlyHint: true })).toBe("write");
    expect(permissionFor("mystery", { destructiveHint: false })).toBe("write");
  });
});
