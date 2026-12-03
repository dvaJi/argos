import { describe, expect, test } from "bun:test";
import { parsePairingInput } from "./pairing";

describe("parsePairingInput", () => {
  test("accepts an address plus a short code", () => {
    expect(parsePairingInput("100.104.2.3", "k7qd m2xp")).toEqual({
      ok: true,
      value: { origin: "http://100.104.2.3:9527", credential: "K7QD-M2XP" },
    });
  });

  test("accepts a pasted pairing link", () => {
    expect(parsePairingInput("http://server:9527/pair?token=abc%2Bdef", "")).toEqual({
      ok: true,
      value: { origin: "http://server:9527", credential: "abc+def" },
    });
  });

  test("rejects a malformed link instead of throwing", () => {
    expect(parsePairingInput("http://server:9527/pair?token=%E0", "")).toEqual({
      ok: false,
      message: "That pairing link is not valid.",
    });
  });
});
