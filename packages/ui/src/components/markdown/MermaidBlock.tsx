import { useEffect, useRef, useState } from "react";

interface MermaidBlockProps {
  node: {
    type?: string;
    language?: string;
    code: string;
    raw?: string;
  };
  isStrict?: boolean;
  className?: string;
}

// Module-scope helper so the dynamic `import("mermaid")` stays out of
// component/hook code.
async function importMermaid() {
  return (await import("mermaid")).default;
}

export function MermaidBlock({ node, className }: MermaidBlockProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    void importMermaid().then((mermaid) => {
      if (cancelled) {
        return;
      }

      mermaid.initialize({
        startOnLoad: false,
        theme: "default",
        securityLevel: "loose",
        // mermaid 12 defaults to ELK layout and a new look; keep the previous rendering.
        layout: "dagre",
        look: "classic",
      });

      const id = `mermaid-${Math.random().toString(36).slice(2, 9)}`;
      mermaid
        .render(id, node.code)
        .then(({ svg: renderedSvg }) => {
          if (!cancelled) {
            setSvg(renderedSvg);
            setError(null);
          }
        })
        .catch((error_: Error) => {
          if (!cancelled) {
            setError(error_.message);
            setSvg(null);
          }
        });
    });

    return () => {
      cancelled = true;
    };
  }, [node.code]);

  if (error) {
    return (
      <pre
        className={`text-xs p-3 bg-red-50 dark:bg-red-900/20 text-red-600 dark:text-red-400 rounded-lg overflow-auto ${className ?? ""}`}
      >
        {node.code}
      </pre>
    );
  }

  if (!svg) {
    return (
      <div className={`flex items-center justify-center p-4 text-muted-foreground text-xs ${className ?? ""}`}>
        Loading diagram...
      </div>
    );
  }

  return (
    <div ref={containerRef} className={`overflow-auto ${className ?? ""}`} dangerouslySetInnerHTML={{ __html: svg }} />
  );
}
