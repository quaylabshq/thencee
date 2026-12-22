import { useEffect, useRef } from "react";
import type { Options } from "react-markdown";
import type { Element } from "hast";
import type { Nodes, Root } from "mdast";
import {
  findAndReplace,
  type RegExpMatchObject,
} from "mdast-util-find-and-replace";
import type { Plugin } from "unified";

function escapedDollars(raw: string, input: string) {
  const escaped = new Set<number>();
  const dollars = input.matchAll(/\$/g);
  for (const marker of raw.matchAll(/\\\\|\\?\$/g)) {
    if (marker[0] === "\\\\") continue;
    const dollar = dollars.next().value;
    if (dollar && marker[0] === "\\$") escaped.add(dollar.index);
  }
  return escaped;
}

export const inlineEquations: Plugin<[], Root> = () => (tree, file) => {
  const source = file.toString().replace(/^\uFEFF/, "");
  const hasEscapes = source.includes("\\$");
  let escaped = new Set<number>();
  let previous: Nodes | undefined;
  findAndReplace(tree, [
    /\$(?![\s${])([^$\r\n]*[^\s$])\$(?![\w${(])/g,
    (
      match: string,
      value: string,
      { stack, input, index }: RegExpMatchObject,
    ) => {
      const node = stack[stack.length - 1];
      if (hasEscapes && node !== previous) {
        previous = node;
        const raw = node.position
          ? source.slice(node.position.start.offset, node.position.end.offset)
          : input;
        escaped = escapedDollars(raw, input);
      }
      if (escaped.has(index) || escaped.has(index + match.length - 1))
        return false;
      return { type: "inlineMath", value };
    },
  ]);
};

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
