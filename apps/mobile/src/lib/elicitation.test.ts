import { describe, expect, test } from "bun:test";
import { buildContent, invalidFields, missingFields, parseElicitation } from "./elicitation";

// Payload shape published by the daemon's ACP host (`extra.elicitationPayload`).
const formPayload = JSON.stringify({
  mode: "form",
  message: "Configure the deploy",
  title: "Deploy settings",
  properties: {
    target: { type: "string", title: "Target", enum: ["staging", "prod"], enumNames: ["Staging", "Production"] },
    replicas: { type: "integer", title: "Replicas" },
    dryRun: { type: "boolean", title: "Dry run" },
    regions: { type: "array", items: { oneOf: [{ const: "eu", title: "Europe" }, { const: "us" }] } },
    tags: { type: "array", items: { type: "string" } },
    note: { type: "string", description: "Anything else" },
  },
  required: ["target", "replicas"],
});

describe("elicitation payloads", () => {
  test("form fields keep their kinds, labels and options", () => {
    const parsed = parseElicitation(formPayload);
    expect(parsed?.mode).toBe("form");
    if (parsed?.mode !== "form") {
      throw new Error("expected a form");
    }
    expect(parsed.title).toBe("Deploy settings");
    expect(parsed.fields.map((field) => [field.key, field.kind, field.required])).toEqual([
      ["target", "choice", true],
      ["replicas", "integer", true],
      ["dryRun", "boolean", false],
      ["regions", "multi_choice", false],
      ["tags", "list", false],
      ["note", "text", false],
    ]);
    expect(parsed.fields[0].options).toEqual([
      { value: "staging", label: "Staging" },
      { value: "prod", label: "Production" },
    ]);
    expect(parsed.fields[3].options).toEqual([
      { value: "eu", label: "Europe" },
      { value: "us", label: "us" },
    ]);
    expect(parsed.fields[5]).toMatchObject({ label: "note", description: "Anything else" });
  });

  test("url mode", () => {
    expect(parseElicitation(JSON.stringify({ mode: "url", message: "Sign in", url: "https://x.test/a" }))).toEqual({
      mode: "url",
      title: null,
      message: "Sign in",
      url: "https://x.test/a",
    });
  });

  test("unreadable payloads", () => {
    expect(parseElicitation(undefined)).toBeNull();
    expect(parseElicitation("not json")).toBeNull();
  });

  test("required fields and typed content", () => {
    const parsed = parseElicitation(formPayload);
    if (parsed?.mode !== "form") {
      throw new Error("expected a form");
    }
    expect(missingFields(parsed.fields, { target: "prod", replicas: "  " })).toEqual(["Replicas"]);
    // Text that isn't a number is reported as invalid, not silently dropped.
    expect(invalidFields(parsed.fields, { target: "prod", replicas: "abc" })).toEqual(["Replicas"]);
    expect(missingFields(parsed.fields, { target: "prod", replicas: "abc" })).toEqual([]);
    expect(invalidFields(parsed.fields, { target: "prod", replicas: "3.7" })).toEqual([]);
    const values = { target: "prod", replicas: "3.7", dryRun: false, regions: ["eu"], tags: "a, b,", note: "" };
    expect(missingFields(parsed.fields, values)).toEqual([]);
    expect(buildContent(parsed.fields, values)).toEqual({
      target: "prod",
      replicas: 3,
      dryRun: false,
      regions: ["eu"],
      tags: ["a", "b"],
    });
  });
});
