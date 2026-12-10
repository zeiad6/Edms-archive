// Mermaid diagram renderer for Next.js / React.
// Uses mermaid.js (MIT, free) to render text-based diagrams as SVG.

"use client";
import { t } from "@/lib/i18n";
import { useLang } from "@/components/lang-provider";
import { useIsDark } from "@/components/theme-provider";

import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/format";
export { EDMS_DIAGRAMS, buildCountBar } from "@/lib/edms-diagrams";

export type MermaidDiagramType =
  | "flowchart"
  | "sequence"
  | "gantt"
  | "class"
  | "state"
  | "er"
  | "journey"
  | "pie"
  | "gitGraph"
  | "requirement"
  | "kanban"
  | "mindmap";

interface MermaidRendererProps {
  definition: string;
  type?: MermaidDiagramType;
  className?: string;
  id?: string;
}

export function MermaidRenderer({ definition, type, className, id }: MermaidRendererProps) {
  useLang();
  const dark = useIsDark();
  const containerRef = useRef<HTMLDivElement>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const fullDefinition = type && !definition.trimStart().startsWith(type) ? `${type}\n${definition}` : definition;

  useEffect(() => {
    const host = containerRef.current;
    if (!host) return;

    let cancelled = false;
    setLoading(true);
    setError(false);
    host.replaceChildren();

    async function renderDiagram(host: HTMLDivElement) {
      try {
        const { default: mermaid } = await import("mermaid");
        if (cancelled) return;

        // Mermaid is a singleton, so initialize the active theme for every
        // render rather than retaining the first theme seen by the module.
        mermaid.initialize({
          startOnLoad: false,
          theme: dark ? "dark" : "default",
          securityLevel: "strict",
          fontFamily: "Cairo, sans-serif",
        });
        const diagramId = id || `mermaid-diagram-${crypto.randomUUID().replace(/-/g, "")}`;
        const { svg } = await mermaid.render(diagramId, fullDefinition, host);
        if (cancelled) return;

        const { default: DOMPurify } = await import("dompurify");
        if (cancelled) return;
        host.innerHTML = DOMPurify.sanitize(svg, {
          USE_PROFILES: { svg: true, svgFilters: true },
        });
        setLoading(false);
      } catch {
        if (!cancelled) {
          setError(true);
          setLoading(false);
        }
      }
    }

    void renderDiagram(host);
    return () => {
      cancelled = true;
    };
  }, [fullDefinition, id, dark]);

  return (
    <div className={cn("w-full overflow-x-auto", className)}>
      {loading && (
        <div role="status" className="p-2 text-center text-xs text-muted-foreground">
          {t("جارٍ عرض المخطط...")}
        </div>
      )}
      {error && (
        <div role="alert" className="p-2 text-center text-xs text-danger">
          {t("فشل عرض المخطط")}
        </div>
      )}
      <div
        ref={containerRef}
        aria-busy={loading}
        style={{
          minHeight: loading ? "100px" : "auto",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          opacity: loading ? 0.5 : 1,
        }}
      />
    </div>
  );
}
