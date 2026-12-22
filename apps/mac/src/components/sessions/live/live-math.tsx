import { useEffect, useRef } from "react";
import type { Options } from "react-markdown";
import type { Element } from "hast";
import type { Nodes, Root } from "mdast";
import { findAndReplace } from "mdast-util-find-and-replace";

export function inlineEquations() {
  return (tree: Root) => {
    findAndReplace(tree, [
      /\$(?![\s$])([^$\r\n]*[^\s$])\$(?![\w$])/g,
      (_match: string, value: string) => ({ type: "inlineMath", value }),
    ]);
  };
}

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
    if (source.length > 4096) return;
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
