// Turns what the user typed on the connect screen into an origin + pairing credential.
// Accepts either an address plus a short code, or a full `ARGOS1 …` code / pairing
// link (the same entries Argos Desktop accepts) pasted into the address field.

export const DEFAULT_PORT = 9527;

export type PairTarget = { origin: string; credential: string };
export type ParseResult = { ok: true; value: PairTarget } | { ok: false; message: string };

const CODE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** Canonical 8-char short code, tolerating case, dashes, spaces and O/I/L look-alikes. */
export function normalizeShortCode(input: string): string | null {
  const compact = input.toUpperCase().replaceAll(/[\s-]/g, "").replaceAll("O", "0").replaceAll(/[IL]/g, "1");
  if (compact.length !== 8) {
    return null;
  }
  for (const char of compact) {
    if (!CODE_ALPHABET.includes(char)) {
      return null;
    }
  }
  return `${compact.slice(0, 4)}-${compact.slice(4)}`;
}

function parseFullEntry(value: string): ParseResult | null {
  const parts = value.trim().split(/\s+/);
  if (parts.length === 4 && parts[0].toUpperCase() === "ARGOS1") {
    const scheme = parts[1].toUpperCase() === "S" ? "https" : parts[1].toUpperCase() === "P" ? "http" : null;
    if (!scheme) {
      return { ok: false, message: "That Argos code is not valid." };
    }
    return { ok: true, value: { origin: `${scheme}://${parts[2]}`, credential: parts[3] } };
  }
  const match = value.trim().match(/^(https?:\/\/[^/?#\s]+)\/(?:pair)?\?token=([^&#\s]+)/i);
  if (!match) {
    return null;
  }
  try {
    return { ok: true, value: { origin: match[1], credential: decodeURIComponent(match[2]) } };
  } catch {
    return { ok: false, message: "That pairing link is not valid." };
  }
}

/** Normalizes `host`, `host:port` or `http(s)://host[:port]` into an origin. */
export function normalizeOrigin(address: string): string | null {
  let value = address.trim().replace(/\/+$/, "");
  if (!value) {
    return null;
  }
  if (!/^https?:\/\//i.test(value)) {
    value = `http://${value}`;
  }
  const match = value.match(/^(https?):\/\/(\[[^\]]+\]|[^/:?#\s]+)(?::(\d{1,5}))?$/i);
  if (!match) {
    return null;
  }
  const [, scheme, host, port] = match;
  const resolvedPort = port ?? (scheme.toLowerCase() === "https" ? "" : String(DEFAULT_PORT));
  return `${scheme.toLowerCase()}://${host}${resolvedPort ? `:${resolvedPort}` : ""}`;
}

export function parsePairingInput(address: string, code: string): ParseResult {
  const full = parseFullEntry(address) ?? parseFullEntry(code);
  if (full) {
    return full;
  }

  const origin = normalizeOrigin(address);
  if (!origin) {
    return { ok: false, message: "Enter your server address, like 192.168.1.20:9527." };
  }
  if (!code.trim()) {
    return { ok: false, message: "Enter the pairing code shown by your server." };
  }
  const shortCode = normalizeShortCode(code);
  if (!shortCode) {
    return { ok: false, message: "Pairing codes look like K7QD-M2XP." };
  }
  return { ok: true, value: { origin, credential: shortCode } };
}
