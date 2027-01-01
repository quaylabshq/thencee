// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { ToastProvider } from "../../ui/toasts.js";
import { LiveCode } from "./live-code.js";

afterEach(cleanup);

function fence(language: string, source: string, streaming = false) {
  return (
    <ToastProvider scope="code-preview">
      <LiveCode streaming={streaming}>
        <code className={`language-${language}`}>{source + "\n"}</code>
      </LiveCode>
    </ToastProvider>
  );
}

test("completed code highlights text without interpreting markup or changing whitespace", async () => {
  const source = '{\n  "message": "<img src=x>"\n}';
  const { rerender } = render(fence("json", source, true));
  const code = screen.getByRole("group", { name: "JSON code" });
  expect(code.querySelector("span")).toBeNull();
  rerender(fence("json", source));
  await waitFor(() => expect(code.querySelector("span[style]")).toBeTruthy());
  expect(code.textContent).toBe(source + "\n");
  expect(code.querySelector("img")).toBeNull();
  rerender(fence("unknown", "untouched"));
  expect(code.textContent).toBe("untouched\n");
});

test("HTML previews wait for completion, isolate markup and leave the exact source available", async () => {
  const html = [
    '<meta http-equiv="refresh" content="0;url=https://example.org/">',
    '<style>p{display:flex}</style><p class="item">Ready</p>',
    '<form action="https://example.org/"><input><script>alert()</script></form>',
    '<iframe src="https://example.org/"></iframe><img src="file:///tmp/x">',
    '<a href="https://example.org/">Link</a><div onclick="alert()">Tap</div>',
  ].join("");
  const { rerender } = render(fence("html", html, true));
  expect(screen.queryByTitle("HTML preview")).toBeNull();
  rerender(fence("html", html));
  const view = await screen.findByTitle("HTML preview");
  expect(view.getAttribute("sandbox")).toBe("");
  const document = view.getAttribute("srcdoc")!;
  expect(document).toContain("default-src 'none'");
  expect(document).toContain('<p class="item">Ready</p>');
  expect(document).toContain("display:flex");
  expect(document).not.toMatch(
    /example.org|file:|alert|refresh|<input|<form|<iframe/i,
  );
  fireEvent.click(screen.getByRole("button", { name: "Show code" }));
  expect(screen.queryByTitle("HTML preview")).toBeNull();
  expect(screen.getByRole("group").textContent).toBe(html + "\n");
  expect(screen.getByRole("button", { name: "Copy code" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Preview" }));
  expect(await screen.findByTitle("HTML preview")).toBeTruthy();
});

test("SVG stays in an image, drops active elements and returns to source on failure", async () => {
  const source =
    '<svg onload="alert()"><script>alert()</script><image href="https://example.org"/><circle cx="5" cy="5" r="4"/></svg>';
  render(fence("svg", source));
  const image = await screen.findByRole("img", { name: "SVG preview" });
  const url = decodeURIComponent(image.getAttribute("src")!);
  expect(url).toContain("data:image/svg+xml");
  expect(url).toContain("<circle");
  expect(url).not.toMatch(/alert|onload|script|example.org/);
  fireEvent.error(image);
  expect(screen.getByRole("group").textContent).toBe(source + "\n");
});

test("diagrams that could request external images remain copyable source", () => {
  const source = 'flowchart LR\nA@{img: "https://example.org/tracker"}';
  render(fence("mermaid", source));
  expect(screen.getByRole("group", { name: "Mermaid code" }).textContent).toBe(
    source + "\n",
  );
  expect(screen.queryByRole("button", { name: "Show code" })).toBeNull();
});
