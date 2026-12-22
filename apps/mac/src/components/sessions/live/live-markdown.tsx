import { createContext, useContext, memo, useEffect, useState } from "react";
import type { ElementContent, Root } from "hast";
import Markdown, { type Components, type Options } from "react-markdown";
import remarkMath from "remark-math";
import { markdownRemarkPlugins } from "../../reader/markdown-blocks.js";
import { markdownComponents } from "../../reader/resource-content.js";
import { isWebLink, WebLink } from "../../ui/web-link.js";
import { LiveCode } from "./live-code.js";
import { InLink, LiveImage, imageUrlTransform } from "./live-image.js";
import { LiveMath, mathHandlers, inlineEquations } from "./live-math.js";
import "./live-markdown.css";

const Streaming = createContext(false);
const mathPlugins: Options["remarkPlugins"] = [
  ...markdownRemarkPlugins,
  [remarkMath, { singleDollarTextMath: false }],
  inlineEquations,
];

function Block({ children }: React.ComponentProps<"pre">) {
  return <LiveCode streaming={useContext(Streaming)}>{children}</LiveCode>;
}

const components: Components = {
  ...markdownComponents,
  h1: "h3",
  h2: "h4",
  h3: "h5",
  h4: "h6",
  h5: "h6",
  pre: Block,
  var: LiveMath,
  a: ({ href, children }) => (
    <WebLink href={href}>
      <InLink value={isWebLink(href)}>{children}</InLink>
    </WebLink>
  ),
  img: ({ src, alt }) => (
    <LiveImage src={typeof src === "string" ? src : undefined} alt={alt} />
  ),
};

const formattedLimit = 100_000;

function wordSpans() {
  const split = (node: Root | Root["children"][number]) => {
    if (!("children" in node)) return;
    if (
      node.type === "element" &&
      (node.tagName === "code" || node.tagName === "pre")
    )
      return;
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
        next +=
          /^\s*\S+/.exec(text.slice(next))?.[0].length ?? text.length - next;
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
        <Streaming value={streaming}>
          <Markdown
            skipHtml
            urlTransform={imageUrlTransform}
            remarkPlugins={
              !streaming && text.includes("$")
                ? mathPlugins
                : markdownRemarkPlugins
            }
            remarkRehypeOptions={mathHandlers}
            rehypePlugins={streaming ? streamingPlugins : undefined}
            components={components}
          >
            {text}
          </Markdown>
        </Streaming>
      )}
    </div>
  );
});
