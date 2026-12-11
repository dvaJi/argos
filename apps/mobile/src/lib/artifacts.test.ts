import { describe, expect, test } from "bun:test";
import {
  artifactDisplayTitle,
  artifactTypeLabel,
  buildArtifactPreview,
  hasArtifactPreview,
  hasWebPreview,
  parseArtifactContent,
  sanitizeSvg,
} from "./artifacts";

describe("artifact parsing", () => {
  test("splits text around a closed artifact", () => {
    const content =
      'Before\n<antArtifact identifier="doc" type="text/markdown" title="Doc">\n# Hello\n</antArtifact>\nAfter';
    const parts = parseArtifactContent(content, "success");

    expect(parts).toHaveLength(3);
    expect(parts[0]).toEqual({ kind: "text", text: "Before" });
    expect(parts[1]).toMatchObject({
      kind: "artifact",
      artifact: {
        identifier: "doc",
        title: "Doc",
        type: "text/markdown",
        content: "# Hello",
        loading: false,
      },
    });
    expect(parts[2]).toEqual({ kind: "text", text: "After" });
  });

  test("keeps multiple artifacts in order", () => {
    const content =
      '<antArtifact identifier="a" type="application/vnd.ant.code" language="python" title="A">print(1)</antArtifact>' +
      "middle" +
      '<antArtifact identifier="b" type="text/html"><h1>B</h1></antArtifact>';
    const parts = parseArtifactContent(content, "success");

    expect(parts.map((part) => part.kind)).toEqual(["artifact", "text", "artifact"]);
    expect(parts[0]).toMatchObject({ artifact: { identifier: "a", language: "python" } });
    expect(parts[1]).toEqual({ kind: "text", text: "middle" });
    expect(parts[2]).toMatchObject({ artifact: { identifier: "b", type: "text/html" } });
  });

  test("an unclosed tag is a still-loading artifact that takes the rest", () => {
    const parts = parseArtifactContent(
      'Intro\n<antArtifact identifier="page" type="text/html" title="Page">\n<h1>Hi',
      "loading",
    );

    expect(parts).toHaveLength(2);
    expect(parts[0]).toEqual({ kind: "text", text: "Intro" });
    expect(parts[1]).toMatchObject({
      kind: "artifact",
      artifact: { identifier: "page", title: "Page", type: "text/html", content: "<h1>Hi", loading: true },
    });
  });

  test("a closed artifact wins over the same opening tag", () => {
    const parts = parseArtifactContent('<antArtifact identifier="x" title="X">body</antArtifact>', "success");
    expect(parts).toHaveLength(1);
    expect(parts[0]).toMatchObject({ artifact: { identifier: "x", content: "body", loading: false } });
  });

  test("unknown types fall back to code; missing types to markdown", () => {
    const [unknown] = parseArtifactContent('<antArtifact identifier="u" type="image/png">x</antArtifact>', "success");
    const [missing] = parseArtifactContent('<antArtifact identifier="m">x</antArtifact>', "success");

    expect(unknown).toMatchObject({ artifact: { type: "application/vnd.ant.code" } });
    expect(missing).toMatchObject({ artifact: { type: "text/markdown" } });
  });

  test("structured metadata makes the block the artifact", () => {
    const parts = parseArtifactContent("<h1>Body</h1>", "success", {
      identifier: "meta",
      title: "Meta",
      type: "text/html",
    });

    expect(parts).toEqual([
      {
        kind: "artifact",
        artifact: {
          identifier: "meta",
          title: "Meta",
          type: "text/html",
          language: undefined,
          content: "<h1>Body</h1>",
          loading: false,
        },
      },
    ]);
  });

  test("plain text stays text", () => {
    expect(parseArtifactContent("just a reply", "success")).toEqual([{ kind: "text", text: "just a reply" }]);
    expect(parseArtifactContent("", "success")).toEqual([]);
  });
});

describe("display metadata", () => {
  test("titles fall back to content", () => {
    expect(artifactDisplayTitle({ title: "", type: "text/markdown", content: "# Plan\nbody" })).toBe("Plan");
    expect(
      artifactDisplayTitle({ title: "", type: "text/html", content: "<html><title>The Page</title></html>" }),
    ).toBe("The Page");
    expect(
      artifactDisplayTitle({ title: "", type: "application/vnd.ant.mermaid", content: "graph TD\n  A[Start] --> B" }),
    ).toBe("Start");
    expect(
      artifactDisplayTitle({ title: "", type: "application/vnd.ant.code", content: "# sort numbers\nx = 1" }),
    ).toBe("sort numbers");
    expect(artifactDisplayTitle({ title: "Explicit", type: "text/html", content: "<title>Other</title>" })).toBe(
      "Explicit",
    );
  });

  test("labels and previewability", () => {
    expect(artifactTypeLabel("text/html")).toBe("HTML");
    expect(hasArtifactPreview("text/markdown")).toBe(true);
    expect(hasArtifactPreview("application/vnd.ant.code")).toBe(false);
    expect(hasWebPreview("image/svg+xml")).toBe(true);
    expect(hasWebPreview("text/markdown")).toBe(false);
  });
});

describe("preview builders", () => {
  test("HTML preview is the raw document", () => {
    const preview = buildArtifactPreview({
      identifier: "h",
      title: "H",
      type: "text/html",
      content: "<h1>Hi</h1>",
      loading: false,
    });
    expect(preview).toEqual({ html: "<h1>Hi</h1>", javaScriptEnabled: true });
  });

  test("SVG preview is sanitized and runs without JavaScript", () => {
    const content = '<svg onload="alert(1)"><script>alert(2)</script><circle r="4" fill="blue" /></svg>';
    const preview = buildArtifactPreview({
      identifier: "s",
      title: "S",
      type: "image/svg+xml",
      content,
      loading: false,
    });

    expect(preview?.javaScriptEnabled).toBe(false);
    expect(preview?.html).toContain('<circle r="4"');
    expect(preview?.html).not.toContain("alert(1)");
    expect(preview?.html).not.toContain("<script>");
    expect(sanitizeSvg('<a href="javascript:alert(1)">x</a>')).not.toContain("javascript:");
  });

  test("Mermaid escapes source and loads the pinned module", () => {
    const preview = buildArtifactPreview({
      identifier: "m",
      title: "M",
      type: "application/vnd.ant.mermaid",
      content: 'graph TD\n  A["<b>Start</b>"] --> B',
      loading: false,
    });

    expect(preview?.javaScriptEnabled).toBe(true);
    expect(preview?.html).toContain("mermaid@12.4.1");
    expect(preview?.html).toContain('securityLevel: "strict"');
    expect(preview?.html).toContain("&lt;b&gt;Start&lt;/b&gt;");
    expect(preview?.html).not.toContain("<b>Start</b>");
  });

  test("React escapes the closing script tag", () => {
    const preview = buildArtifactPreview({
      identifier: "r",
      title: "R",
      type: "application/vnd.ant.react",
      content: 'const App = () => <div>{"</script>"}</div>;',
      loading: false,
    });

    expect(preview?.javaScriptEnabled).toBe(true);
    expect(preview?.html).toContain("react@18.3.1");
    expect(preview?.html).toContain(String.raw`<\/script>`);
    expect(preview?.html).not.toContain('{"</script>"}');
  });

  test("code and markdown have no WebView document", () => {
    expect(
      buildArtifactPreview({
        identifier: "c",
        title: "",
        type: "application/vnd.ant.code",
        content: "x",
        loading: false,
      }),
    ).toBeNull();
    expect(
      buildArtifactPreview({ identifier: "md", title: "", type: "text/markdown", content: "# x", loading: false }),
    ).toBeNull();
  });
});
