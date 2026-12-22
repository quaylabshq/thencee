import { useEffect, useRef } from "react";
import type { Options } from "react-markdown";
import type { Element } from "hast";
import type { Nodes } from "mdast";

function formula(
  _: unknown,
  node: Extract<Nodes, { type: "inlineMath" | "math" }>,
): Element {
  return {
    type: "element",
    tagName: "var",
    properties: { className: [node.type] },
    children: [{ type: "text", value: node.value }],
  };
}

export const mathHandlers: Options["remarkRehypeOptions"] = {
  handlers: { inlineMath: formula, math: formula },
};

export function LiveMath({ children, className }: React.ComponentProps<"var">) {
  const output = useRef<HTMLSpanElement>(null);
  const displayMode = className === "math";
  const source = typeof children === "string" ? children : "";
  const delimiter = displayMode ? "$$" : "$";
  const fallback = delimiter + source + delimiter;
  useEffect(() => {
    const target = output.current!;
    target.textContent = fallback;
    // Don't reinterpret the text between two prices as an equation.
    if (source.length > 4096 || (!displayMode && /^\d[\s\S]*\s$/.test(source)))
      return;
    let active = true;
    void import("katex")
      .then(({ default: katex }) => {
        if (active)
          katex.render(source, target, {
            displayMode,
            output: "mathml",
            trust: false,
            maxExpand: 200,
            maxSize: 20,
          });
      })
      .catch(() => {
        if (active) target.textContent = fallback;
      });
    return () => {
      active = false;
    };
  }, [source, displayMode, fallback]);
  return (
    <span ref={output} className={displayMode ? "live-equation" : undefined} />
  );
}
