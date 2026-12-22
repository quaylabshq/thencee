// @vitest-environment jsdom
import {
  cleanup,
  render,
  screen,
  within,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { ToastProvider } from "../../ui/toasts.js";
import { LiveMarkdown } from "./live-markdown.js";

afterEach(cleanup);

function message(text: string, streaming = false) {
  return (
    <ToastProvider scope="live-markdown">
      <LiveMarkdown text={text} streaming={streaming} />
    </ToastProvider>
  );
}

test("partial and final replies keep formatted tables and copyable fences", () => {
  const partial = [
    "## Sessions",
    "",
    "| Name | Process |",
    "| --- | ---: |",
    "| **Build** | `42` |",
    "",
    "```sh",
    "echo ready",
  ].join("\n");
  const { rerender } = render(message(partial, true));
  const table = screen.getByRole("region", { name: "Markdown table" });
  expect(table.tabIndex).toBe(0);
  expect(within(table).getByText("Build").closest("strong")).toBeTruthy();
  expect(within(table).getByText("42").tagName).toBe("CODE");
  const shell = screen.getByRole("group", { name: "Shell code" });
  expect(shell.textContent).toBe("echo ready\n");
  rerender(message(partial + "\necho done\n```"));
  expect(shell.textContent).toBe("echo ready\necho done\n");
  expect(screen.getByRole("button", { name: "Copy code" })).toBeTruthy();
});

test("remote content is never embedded and only web links are active", () => {
  const { container } = render(
    message(
      [
        "[Open](https://example.org/) [Local](file:///tmp) [Unsafe](javascript:alert)",
        "![Remote](https://example.org/image.png)",
        "",
        '<img src="https://example.org/raw.png">',
        "",
        "![Script](javascript:alert) ![Vector](data:image/svg+xml;base64,PHN2Zz4=)",
        "![Private](file:///tmp/private.png) ![Network](//example.org/other.png)",
      ].join("\n"),
    ),
  );
  expect(container.querySelector("img, iframe, script")).toBeNull();
  expect(screen.getAllByRole("link")).toHaveLength(2);
  expect(
    screen.getByRole("link", { name: "Remote" }).getAttribute("href"),
  ).toBe("https://example.org/image.png");
  expect(screen.getByRole("link", { name: "Open" }).getAttribute("href")).toBe(
    "https://example.org/",
  );
});

test("oversized turns stay readable without parsing or truncating them", () => {
  const text = "**start**\n" + "x".repeat(100_000) + "\nend";
  const { container } = render(message(text));
  expect(container.textContent).toBe(text);
  expect(container.querySelector("strong")).toBeNull();
});

test("only raster Markdown images embed inline and linked images keep one action", () => {
  const src = "data:image/png;base64,iVBORw0KGgo=";
  const { container } = render(
    message(
      `![Chart](${src}) [![Details](${src})](https://example.org/) [Image](${src})`,
    ),
  );
  expect(screen.getByRole("img", { name: "Chart" }).getAttribute("src")).toBe(
    src,
  );
  expect(
    screen.getByRole("button", { name: "Preview image: Chart" }),
  ).toBeTruthy();
  expect(screen.getAllByRole("link")).toHaveLength(1);
  expect(screen.getByRole("link", { name: "Details" })).toBeTruthy();
  expect(container.querySelector("a button")).toBeNull();
});

test("math renders on completion and preserves prices, code and invalid expressions", async () => {
  const text = "The range is $5 to $10.\n\n$x^2$ and `$x$` and $\\badCommand$.";
  const { container, rerender } = render(message(text, true));
  expect(container.querySelector("math")).toBeNull();
  rerender(message(text));
  await waitFor(() =>
    expect(container.querySelector("math msup")).toBeTruthy(),
  );
  expect(container.textContent).toContain("The range is $5 to $10.");
  expect(container.querySelector("code")?.textContent).toBe("$x$");
  expect(container.textContent).toContain("$\\badCommand$");
});
