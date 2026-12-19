import { CopyIcon, InfoIcon } from "lucide-react";
import type { Blockquote, Parent, Root } from "mdast";
import React from "react";
import remarkGfm from "remark-gfm";
import type { Plugin } from "unified";
import { CopyLinkButton } from "../ui/copy-link-button.js";
import { Icon } from "../ui/icon.js";
import { MermaidDiagram } from "./mermaid-diagram.js";

/** Set inside a reader that sets Markdown with the package prose styles, with the title its page header shows. */
export const ProseContext = React.createContext<{ title: string } | null>(null);

const headingText = (text: string) =>
  text.replace(/[*_`]/g, "").replace(/\s+/g, " ").trim().toLocaleLowerCase();

/**
 * Drops a document's opening heading when it repeats the page title, so a reader shows the name once.
 * Only an ATX heading on the first non-blank line counts, compared without case, emphasis or extra spaces.
 */
export function withoutTitleHeading(markdown: string, title: string) {
  const opening =
    /^(?:[ \t]*\r?\n)*[ \t]{0,3}#{1,6}[ \t]+(.*?)[ \t#]*(?:\r?\n|$)/.exec(
      markdown,
    );
  return opening && headingText(opening[1]) === headingText(title)
    ? markdown.slice(opening[0].length)
    : markdown;
}
import { useToasts } from "../ui/toasts.js";

const alertMarker =
  /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*(?:\r\n?|\n|$)/;

function markCallout(quote: Blockquote, source: string) {
  const paragraph = quote.children[0];
  if (
    paragraph?.type !== "paragraph" ||
    paragraph.position?.start.line !== quote.position?.start.line
  )
    return;
  const first = paragraph.children[0];
  const offset = first?.position?.start.offset;
  if (
    first?.type !== "text" ||
    !first.value.startsWith("[!") ||
    offset === undefined
  )
    return;

  const marker = alertMarker.exec(source.slice(offset));
  if (!marker) return;
  const label = marker[1][0] + marker[1].slice(1).toLowerCase();
  first.value = first.value.replace(alertMarker, "");
  if (!first.value) {
    paragraph.children.shift();
    if (paragraph.children[0]?.type === "break") paragraph.children.shift();
  }
  if (!paragraph.children.length) quote.children.shift();
  quote.data = {
    ...quote.data,
    hName: "aside",
    hProperties: { ariaLabel: label },
  };
}

const remarkCallouts: Plugin<[], Root> = () => (tree, file) => {
  const source = file.toString().replace(/^\uFEFF/, "");
  function visit(parent: Parent) {
    for (const node of parent.children) {
      if (node.type === "blockquote") markCallout(node, source);
      if ("children" in node) visit(node);
    }
  }
  visit(tree);
};

export const markdownRemarkPlugins = [remarkGfm, remarkCallouts];

export function MarkdownCallout({
  children,
  "aria-label": label,
}: React.ComponentProps<"aside">) {
  return (
    <div className="markdown-callout" role="note" aria-label={label}>
      <div className="markdown-callout-title">
        <Icon icon={InfoIcon} size="sm" />
        {label}
      </div>
      {children}
    </div>
  );
}

const languageNames = new Map([
  ["sh", "Shell"],
  ["bash", "Bash"],
  ["js", "JavaScript"],
  ["ts", "TypeScript"],
  ["json", "JSON"],
  ["mermaid", "Mermaid"],
]);

function CodeCopyButton({ source }: { source: string }) {
  const { notify } = useToasts();
  return (
    <CopyLinkButton
      value={source}
      label="Copy"
      accessibleLabel="Copy code"
      copiedMessage="Code copied"
      errorTitle="Couldn’t copy code"
      icon={CopyIcon}
      variant="tertiary"
      onError={(error) => {
        if (error)
          notify({
            kind: "error",
            title: "Couldn’t copy code. Select the code and copy it manually.",
          });
      }}
    />
  );
}

export function MarkdownPre({
  children,
  diagrams = true,
}: React.ComponentProps<"pre"> & { diagrams?: boolean }) {
  const prose = React.useContext(ProseContext);
  const code = React.Children.toArray(children)[0];
  if (
    !React.isValidElement<{ className?: string; children?: React.ReactNode }>(
      code,
    ) ||
    code.type !== "code"
  )
    return <pre>{children}</pre>;
  const text = code.props.children ?? "";
  if (typeof text !== "string") return <pre>{children}</pre>;
  const source = text.replace(/\n$/, "");
  const language = code.props.className
    ?.split(/\s+/)
    .find((name) => name.startsWith("language-"))
    ?.slice("language-".length);
  const label = language ? (languageNames.get(language) ?? language) : "Code";
  const block = (
    <div className={prose ? "th-prose__code" : "markdown-code-block"}>
      <div className={prose ? "th-prose__code-header" : "markdown-code-header"}>
        <span>{label}</span>
        <CodeCopyButton source={source} />
      </div>
      <pre
        role="group"
        aria-label={language ? `${label} code` : "Code"}
        tabIndex={0}
      >
        {children}
      </pre>
    </div>
  );
  return diagrams && language === "mermaid" ? (
    <MermaidDiagram source={source} fallback={block} />
  ) : (
    block
  );
}
