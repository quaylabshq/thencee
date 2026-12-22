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

test("linked images keep a single action when the outer link is active", () => {
  const { container } = render(
    message(
      "[![Details](https://example.org/a.png)](https://example.org/) [![Chart](https://example.org/b.png)](chart.png)",
    ),
  );
  expect(
    screen.getByRole("link", { name: "Details" }).getAttribute("href"),
  ).toBe("https://example.org/");
  expect(screen.getByRole("link", { name: "Chart" }).getAttribute("href")).toBe(
    "https://example.org/b.png",
  );
  expect(container.querySelector("a a, a button")).toBeNull();
});

test("prices and shell variables do not swallow images or later math", async () => {
  const { container } = render(
    message(
      "Use $HOME and $PATH. Budget $12–$18. Spend $8 for ![Report](https://example.org/chart.png) and $10 for $x^2$.",
    ),
  );
  expect(container.textContent).toContain(
    "Use $HOME and $PATH. Budget $12–$18. Spend $8 for",
  );
  expect(screen.getByRole("link", { name: "Report" })).toBeTruthy();
  await waitFor(() =>
    expect(container.querySelector("math msup")).toBeTruthy(),
  );
});

test("paths, command substitutions and escaped dollars stay literal next to a formula", async () => {
  const shell =
    "PATH=$HOME/bin:${PATH} and ${HOME}/${PROJECT}/app and $USER/$(pwd)";
  const { container } = render(
    message(shell + " and \\$HOME\\$ next to $x^2$."),
  );
  await waitFor(() =>
    expect(container.querySelector("math msup")).toBeTruthy(),
  );
  expect(container.querySelectorAll("math")).toHaveLength(1);
  expect(container.textContent).toContain(shell + " and $HOME$ next to ");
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
