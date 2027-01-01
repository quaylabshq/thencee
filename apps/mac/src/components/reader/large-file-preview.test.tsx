// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { FileDiffCard, SourceCard } from "./file-diff.js";
import { isLargeFile } from "./large-file-preview.js";
import { FormattedFileMarkdown, ResourceContent } from "./resource-content.js";

afterEach(cleanup);

const large =
  "---\r\nowner: team\r\n---\r\n" +
  "x".repeat(1024 * 1024) +
  "\nLast line 😀\r\n";

test("limits both UTF-8 bytes and line count", () => {
  expect(isLargeFile("x".repeat(262_144))).toBe(false);
  expect(isLargeFile("x".repeat(262_145))).toBe(true);
  expect(isLargeFile("é".repeat(131_072))).toBe(false);
  expect(isLargeFile("é".repeat(131_073))).toBe(true);
  expect(isLargeFile("x\r\n".repeat(9999))).toBe(false);
  expect(isLargeFile("x\r".repeat(10_000))).toBe(true);
  expect(isLargeFile(null)).toBe(false);
});

test("formatted rendering keeps all large source text and returns to formatted Markdown for small content", () => {
  const { rerender } = render(<FormattedFileMarkdown content={large} />);
  expect(
    screen.getByLabelText("Plain text").querySelector("pre")?.textContent,
  ).toBe(large);
  expect(screen.queryByRole("article")).toBeNull();
  rerender(<FormattedFileMarkdown content="# Small heading" />);
  expect(screen.getByRole("heading").textContent).toBe("Small heading");
  expect(screen.queryByText(/Large file/)).toBeNull();
});

test("raw file cards keep their path and all the large file text", () => {
  const { container, rerender } = render(
    <SourceCard path="notes.md" content={large} />,
  );
  expect(screen.getByRole("heading").textContent).toBe("notes.md");
  expect(container.querySelector("pre")?.textContent).toBe(large);
  expect(screen.queryByLabelText("Markdown source")).toBeNull();
  rerender(<SourceCard path="notes.md" content="# Small heading" />);
  expect(screen.getByLabelText("Markdown source").textContent).toContain(
    "# Small heading",
  );
});

test("large previous revisions and removed files are available in full without diff highlighting", () => {
  const { rerender } = render(
    <FileDiffCard path="notes.md" before={large} after="new" />,
  );
  expect(screen.getByLabelText("Before text").textContent).toBe(large);
  expect(screen.getByLabelText("After text").textContent).toBe("new");
  rerender(
    <FileDiffCard
      path="notes.md"
      before={large}
      after=""
      status="removed"
      showRemovedContent
    />,
  );
  expect(screen.getByLabelText("Before text").textContent).toBe(large);
  expect(screen.queryByLabelText("After text")).toBeNull();
  rerender(
    <FileDiffCard path="notes.md" before="" after={large} status="added" />,
  );
  expect(screen.queryByLabelText("Before text")).toBeNull();
  expect(screen.getByLabelText("After text").textContent).toBe(large);
  expect(screen.getByRole("status").textContent).toMatch(
    /Changes aren’t highlighted/,
  );
});

test("queued snapshots and legacy comparison fallback also show complete large text", () => {
  const { container, rerender } = render(
    <ResourceContent
      inspection={{ content: large, previous: null, paths: null }}
      changes={false}
      markdown={false}
    />,
  );
  expect(container.querySelector("pre")?.textContent).toBe(large);
  rerender(
    <ResourceContent
      inspection={{ content: "new", previous: large, paths: null }}
      changes
      markdown={false}
    />,
  );
  expect(screen.getByLabelText("Before text").textContent).toBe(large);
  expect(screen.getByLabelText("After text").textContent).toBe("new");
  const unchanged = "Keep the shared checklist.\n".repeat(40_000);
  rerender(
    <ResourceContent
      inspection={{
        content: "Updated wording.\n" + unchanged,
        previous: "Original wording.\n" + unchanged,
        paths: null,
      }}
      changes
      markdown={false}
    />,
  );
  const marked = screen.getByLabelText("File changes");
  expect(marked.querySelector(".addition")?.textContent).toContain(
    "Updated wording.",
  );
  expect(marked.querySelector(".deletion")?.textContent).toContain(
    "Original wording.",
  );
  expect(marked.querySelectorAll(".large-file-chunk").length).toBeGreaterThan(
    1,
  );
});
