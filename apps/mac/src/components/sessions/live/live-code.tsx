import {
  useEffect,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import {
  MarkdownCodeBlock,
  readMarkdownCode,
} from "../../reader/markdown-blocks.js";
import { MermaidDiagram } from "../../reader/mermaid-diagram.js";
import { Button } from "../../ui/button.js";
import "./live-code.css";

type SourceProps = { source: string; language: string; children: ReactNode };

function HighlightedCode({ source, language, children }: SourceProps) {
  const [tokens, setTokens] = useState<ReactNode>();
  useEffect(() => {
    let active = true;
    void import("./live-highlight.js")
      .then(({ highlight }) =>
        active ? highlight(source, language) : undefined,
      )
      .then((lines) => {
        if (!active || !lines) return;
        setTokens(
          lines.map((line) => [
            line.map(({ color, content, offset }) => {
              const style = { color };
              return (
                <span key={offset} style={style}>
                  {content}
                </span>
              );
            }),
            "\n",
          ]),
        );
      })
      .catch(() => {
        // Older WebViews may lack the regular expression features used by a grammar.
      });
    return () => {
      active = false;
    };
  }, [source, language]);
  return tokens ? (
    <code className={`language-${language}`}>{tokens}</code>
  ) : (
    children
  );
}

// The sandbox keeps markup out of the app. The document policy also blocks
// requests from styles, which remain useful for static interface previews.
const frameHeader = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><style>:root{color-scheme:light dark;font:menu}</style>`;

async function previewDocument(source: string, language: string) {
  const { default: purifier } = await import("dompurify");
  if (language === "svg") {
    const svg = purifier.sanitize(source, {
      USE_PROFILES: { svg: true },
      FORBID_TAGS: ["image", "use", "a"],
      FORBID_ATTR: ["href", "xlink:href"],
      RETURN_DOM_FRAGMENT: true,
    })?.firstElementChild;
    if (!(svg instanceof SVGSVGElement)) return null;
    return (
      "data:image/svg+xml;charset=utf-8," +
      encodeURIComponent(new XMLSerializer().serializeToString(svg))
    );
  }
  const html = purifier.sanitize(source, {
    FORCE_BODY: true,
    ALLOWED_TAGS: [
      "style main section header footer nav article aside",
      "div span p strong em b i small code pre h1 h2 h3 h4 h5 h6 hr br",
      "ol ul li dl dt dd blockquote table thead tbody tfoot tr th td caption",
      "button details summary progress meter",
    ]
      .join(" ")
      .split(" "),
    ALLOWED_ATTR:
      "id class style colspan rowspan open value max min disabled".split(" "),
    ALLOW_DATA_ATTR: false,
  });
  return html.trim() ? frameHeader + html : null;
}

function MarkupPreview({ source, language, children }: SourceProps) {
  const [result, show] = useState<string | null>();
  useEffect(() => {
    let active = true;
    void previewDocument(source, language).then(
      (document) => {
        if (active) show(document);
      },
      () => {
        if (active) show(null);
      },
    );
    return () => {
      active = false;
    };
  }, [source, language]);
  if (!result)
    return (
      <>
        {result === null && (
          <p role="status">Preview unavailable. Showing source.</p>
        )}
        {children}
      </>
    );
  return language === "svg" ? (
    <img
      className="live-code-svg"
      src={result}
      alt="SVG preview"
      onError={() => show(null)}
    />
  ) : (
    <iframe
      className="live-code-html"
      loading="lazy"
      sandbox=""
      referrerPolicy="no-referrer"
      title="HTML preview"
      srcDoc={result}
    />
  );
}

function canPreview(language: string, source: string) {
  if (!source.trim() || source.length > 50_000) return false;
  if (language === "html" || language === "svg") return true;
  // Mermaid can fetch image nodes during layout, before it returns an SVG.
  return (
    language === "mermaid" &&
    !/(?:@\s*\{|%%\s*\{|^\s*---|\/\/|url\s*\(|<\s*img\b)/im.test(source)
  );
}

export function LiveCode({
  children,
  streaming,
}: ComponentProps<"pre"> & { streaming: boolean }) {
  const [showCode, setShowCode] = useState(false);
  const fence = readMarkdownCode(children);
  if (!fence) return <pre>{children}</pre>;
  const { source } = fence;
  const language = fence.language?.toLowerCase() ?? "";
  const preview = !streaming && canPreview(language, source);
  const key = `${language}:${source}`;
  function renderPreview(code: ReactNode) {
    return language === "mermaid" ? (
      <MermaidDiagram source={source} fallback={code} />
    ) : (
      <MarkupPreview key={key} language={language} source={source}>
        {code}
      </MarkupPreview>
    );
  }
  return (
    <MarkdownCodeBlock
      source={source}
      language={
        language === "html" || language === "svg"
          ? language.toUpperCase()
          : fence.language
      }
      action={
        preview && (
          <Button
            className="live-code-toggle"
            size="sm"
            variant="tertiary"
            onClick={() => setShowCode(!showCode)}
          >
            {showCode ? "Preview" : "Show code"}
          </Button>
        )
      }
      renderPreview={preview && !showCode ? renderPreview : undefined}
    >
      {!streaming &&
      language &&
      source.length <= 20_000 &&
      (!preview || showCode) ? (
        <HighlightedCode key={key} language={language} source={source}>
          {children}
        </HighlightedCode>
      ) : (
        children
      )}
    </MarkdownCodeBlock>
  );
}
