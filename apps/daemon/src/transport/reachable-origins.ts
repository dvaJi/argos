import { networkInterfaces } from "node:os";

const WILDCARD_HOSTS = new Set(["0.0.0.0", "::", "[::]"]);

type InterfaceAddress = { address: string; family: string | number; internal: boolean };

/**
 * Origins other devices can use to reach this daemon.
 *
 * A wildcard bind (`0.0.0.0`) is not an address a phone can dial, so it expands
 * to every non-internal IPv4 interface (LAN, Tailscale/overlay, ...). A
 * specific bind host is returned as-is. Loopback binds return nothing: no
 * other device can reach them.
 */
export function resolveReachableOrigins(
  host: string,
  port: number,
  interfaces: Record<string, Array<InterfaceAddress> | undefined> = networkInterfaces(),
): Array<string> {
  const normalizedHost = host.trim().toLowerCase();
  if (normalizedHost === "127.0.0.1" || normalizedHost === "localhost" || normalizedHost === "::1") {
    return [];
  }
  if (!WILDCARD_HOSTS.has(normalizedHost)) {
    const formatted = normalizedHost.includes(":") && !normalizedHost.startsWith("[") ? `[${host}]` : host;
    return [`http://${formatted}:${port}`];
  }

  const origins: Array<string> = [];
  for (const addresses of Object.values(interfaces)) {
    for (const entry of addresses ?? []) {
      const isIpv4 = entry.family === "IPv4" || entry.family === 4;
      if (!isIpv4 || entry.internal || entry.address.startsWith("169.254.")) {
        continue;
      }
      const origin = `http://${entry.address}:${port}`;
      if (!origins.includes(origin)) {
        origins.push(origin);
      }
    }
  }
  return origins;
}
