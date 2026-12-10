import { describe, expect, it } from "bun:test";
import {
  lineDiff,
  matchesWhen,
  parseDuration,
  readPath,
  renderTemplate,
  resolveEnvRefs,
} from "../src/host/triggers/util";

describe("trigger event helpers", () => {
  it("reads dotted paths and array indexes", () => {
    expect(readPath({ body: { labels: [{ name: "bug" }, { name: "via-report" }] } }, "body.labels.1.name")).toBe(
      "via-report",
    );
  });

  it("applies filter operators", () => {
    const context = {
      payload: { body: { action: "opened", issue: { labels: [{ name: "via-report" }] } } },
    };
    expect(matchesWhen(context, { "payload.body.action": "opened" })).toBe(true);
    expect(matchesWhen(context, { "payload.body.action": { ne: "closed" } })).toBe(true);
    expect(matchesWhen(context, { "payload.body.action": { regex: "^open" } })).toBe(true);
    expect(matchesWhen(context, { "payload.body.action": { in: ["opened", "labeled"] } })).toBe(true);
    expect(matchesWhen(context, { "payload.body.issue.labels": { contains: { name: "via-report" } } })).toBe(true);
  });

  it("renders prompt templates", () => {
    expect(renderTemplate("Hi {{ payload.name }}", { payload: { name: "Ada" } })).toEqual({
      text: "Hi Ada",
      templated: true,
    });
    expect(renderTemplate("plain", {})).toEqual({ text: "plain", templated: false });
  });

  it("leaves placeholders outside the event context untouched", () => {
    expect(renderTemplate("Bump {{ .Values.image }} and {{ foo.bar }}", { payload: {}, event: "x" })).toEqual({
      text: "Bump {{ .Values.image }} and {{ foo.bar }}",
      templated: false,
    });
  });

  it("only resolves ARGOS_TRIGGER_ environment references", () => {
    process.env.ARGOS_TRIGGER_TEST_TOKEN = "abc";
    try {
      expect(resolveEnvRefs("Bearer ${ARGOS_TRIGGER_TEST_TOKEN}")).toBe("Bearer abc");
    } finally {
      delete process.env.ARGOS_TRIGGER_TEST_TOKEN;
    }
    expect(() => resolveEnvRefs("${PATH}")).toThrow(/ARGOS_TRIGGER_/);
  });

  it("parses durations", () => {
    expect(parseDuration("5m", 0)).toBe(300_000);
    expect(parseDuration("30s", 0)).toBe(30_000);
    expect(parseDuration(undefined, 1_000)).toBe(1_000);
  });

  it("diffs output lines", () => {
    expect(lineDiff("a\nb", "a\nc")).toEqual({ added: ["c"], removed: ["b"] });
  });
});
