import { describe, expect, test } from "bun:test";
import { chatFromLink, ntfySubscribeUrl, topicUrl } from "./push";

describe("ntfy links", () => {
  test("subscribe links for https and http servers", () => {
    expect(ntfySubscribeUrl("https://ntfy.sh", "argos-abc")).toBe("ntfy://ntfy.sh/argos-abc");
    expect(ntfySubscribeUrl("https://push.example.com/ntfy/", "t")).toBe("ntfy://push.example.com/ntfy/t");
    expect(ntfySubscribeUrl("http://100.104.2.3:8080", "t")).toBe("ntfy://100.104.2.3:8080/t?secure=false");
  });

  test("topic web address", () => {
    expect(topicUrl("https://ntfy.sh/", "argos-abc")).toBe("https://ntfy.sh/argos-abc");
  });
});

describe("argos links", () => {
  test("open a chat", () => {
    expect(chatFromLink("argos://chat/abc-123")).toBe("abc-123");
    expect(chatFromLink("argos://chat/a%2Fb?x=1")).toBe("a/b");
    expect(chatFromLink("argos://open")).toBeNull();
  });
});
