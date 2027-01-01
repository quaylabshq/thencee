import React from "react";

const maxFormattedBytes = 256 * 1024;
const maxFormattedLines = 10_000;

export function isLargeFile(content: string | null | undefined): boolean {
  if (!content) return false;
  if (
    content.length > maxFormattedBytes ||
    (content.length > maxFormattedBytes / 3 &&
      new TextEncoder().encode(content).length > maxFormattedBytes)
  )
    return true;

  let lines = 1;
  for (const _ of content.matchAll(/\r\n|\r|\n/g)) {
    if (++lines > maxFormattedLines) return true;
  }
  return false;
}

export function LargeFileChunks({ content }: { content: string }) {
  const chunks = React.useMemo(() => {
    const result: { offset: number; text: string }[] = [];
    const lineBreak = /\r\n?|\n/g;
    let start = 0;
    while (start < content.length) {
      lineBreak.lastIndex = start + 8192;
      const boundary = lineBreak.exec(content);
      const end = boundary ? lineBreak.lastIndex : content.length;
      result.push({ offset: start, text: content.slice(start, end) });
      start = end;
    }
    return result;
  }, [content]);
  return chunks.map(({ offset, text }) => (
    <span className="large-file-chunk" key={offset}>
      {text}
    </span>
  ));
}

export function LargeFileText({
  content,
  label,
}: {
  content: string;
  label?: string;
}) {
  return (
    <pre
      className="source-plain large-file-text"
      role={label ? "region" : undefined}
      aria-label={label ? `${label} text` : undefined}
      tabIndex={label ? 0 : undefined}
    >
      <LargeFileChunks content={content} />
    </pre>
  );
}

export function LargeFileNotice() {
  return (
    <p className="detail-context large-file-notice" role="status">
      Large file. Showing the full text without formatting to keep the app
      responsive.
    </p>
  );
}

export function LargeFilePreview({ content }: { content: string }) {
  return (
    <div className="detail-document">
      <LargeFileNotice />
      <section
        className="source-card source-card--plain"
        aria-label="Plain text"
      >
        <LargeFileText content={content} />
      </section>
    </div>
  );
}

export function LargeFileComparison({
  before,
  after,
}: {
  before: string;
  after: string;
}) {
  return (
    <div className="detail-document">
      <p className="detail-context large-file-notice" role="status">
        Changes aren’t highlighted for this comparison. Showing the full text to
        keep the app responsive.
      </p>
      {[
        { label: "Before", content: before },
        { label: "After", content: after },
      ]
        .filter(({ content }) => content !== "")
        .map(({ label, content }) => (
          <section
            key={label}
            className="source-card--plain large-file-version"
            aria-label={label}
          >
            <header className="source-card-header">
              <h3 className="diff-card-path">{label}</h3>
            </header>
            <LargeFileText content={content} label={label} />
          </section>
        ))}
    </div>
  );
}
