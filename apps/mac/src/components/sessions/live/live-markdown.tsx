import { memo, useEffect, useState } from "react";
import type { ElementContent, Root } from "hast";
import Markdown, { type Components } from "react-markdown";
import {
  MarkdownPre,
  markdownRemarkPlugins,
} from "../../reader/markdown-blocks.js";
import { markdownComponents } from "../../reader/resource-content.js";
import "./live-markdown.css";

const components: Components = {
  ...markdownComponents,
  h1: "h3",
  h2: "h4",
  h3: "h5",
  h4: "h6",
  h5: "h6",
  pre: ({ children }) => <MarkdownPre diagrams={false}>{children}</MarkdownPre>,
};

const formattedLimit = 100_000;

// While a reply streams, each word gets its own span so it can fade in once.
// Code stays untouched so it remains copyable as written.
function wordSpans() {
  const split = (node: Root | Root["children"][number]) => {
    if (!("children" in node)) return;
    if (node.type === "element" && (node.tagName === "code" || node.tagName === "pre")) return;
    node.children = node.children.flatMap((child): ElementContent[] => {
      if (child.type !== "text") {
        split(child);
        return [child as ElementContent];
      }
      return child.value.split(/(\s+)/).map((part) =>
        /^\s*$/.test(part)
          ? { type: "text", value: part }
          : {
              type: "element",
              tagName: "span",
              properties: { className: ["live-word"] },
              children: [{ type: "text", value: part }],
            },
      );
    });
  };
  return split;
}
const streamingPlugins = [wordSpans];

// Releases streamed text a word at a time, faster when it falls behind.
// Text already on screen when the reply opens is shown at once.
function usePaced(text: string, streaming: boolean) {
  const [shown, setShown] = useState(text.length);
  const end = Math.min(shown, text.length);
  useEffect(() => {
    if (!streaming || end >= text.length) return;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setShown(text.length);
      return;
    }
    const behind = text.length - end;
    const words = behind > 400 ? 8 : behind > 120 ? 3 : 1;
    const timer = setTimeout(() => {
      let next = end;
      for (let i = 0; i < words && next < text.length; i++)
        next += /^\s*\S+/.exec(text.slice(next))?.[0].length ?? text.length - next;
      setShown(next);
    }, 40);
    return () => clearTimeout(timer);
  }, [text, streaming, end]);
  return streaming ? text.slice(0, end) : text;
}

export const LiveMarkdown = memo(function LiveMarkdown({
  text: full,
  streaming = false,
}: {
  text: string;
  streaming?: boolean;
}) {
  const text = usePaced(full, streaming);
  if (!text) return null;
  return (
    <div className="live-markdown markdown-content" aria-busy={streaming}>
      {text.length > formattedLimit ? (
        <div className="live-markdown-plain">{text}</div>
      ) : (
        <Markdown
          skipHtml
          remarkPlugins={markdownRemarkPlugins}
          rehypePlugins={streaming ? streamingPlugins : undefined}
          components={components}
        >
          {text}
        </Markdown>
      )}
    </div>
  );
});
