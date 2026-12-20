// Measures the dialogs in a running gallery, in light and dark:
// 1. Showing and clearing an error or a busy state changes no dialog's size and moves no button.
// 2. In every state, including the longest content, no one-line element wraps, nothing spills out of the
//    dialog, the dialog fits a 1160x800 window, and a path keeps its end visible.
// Usage: bun packages/thencee-ui/scripts/check-dialogs.ts [gallery url]
import { chromium, type Page } from "@playwright/test";

const base = process.argv[2] ?? "http://127.0.0.1:5180";
type Box = { key: string; x: number; y: number; width: number; height: number };

/** The dialog and every button in it, relative to the stage that holds it. */
function measure(page: Page, frame: string) {
  return page.evaluate((frame) => {
    const stage = globalThis.document.querySelector(
      `[data-proof-frame="${frame}"]`,
    )!;
    const origin = stage.getBoundingClientRect();
    const dialog = stage.querySelector(".th-dialog")!;
    return [dialog, ...dialog.querySelectorAll("button")].map(
      (element, index): Box => {
        const { x, y, width, height } = element.getBoundingClientRect();
        const key = index ? `button "${element.textContent}"` : "dialog";
        return { key, x: x - origin.x, y: y - origin.y, width, height };
      },
    );
  }, frame);
}

/** A button whose label changes with the state keeps its far edge, so only that edge is held. */
function moved(before: Box[], after: Box[]) {
  return before.flatMap((box, index) => {
    const other = after[index];
    if (!other) return [`${box.key} disappeared`];
    const sides =
      box.key === other.key
        ? [box.x - other.x, box.width - other.width]
        : [box.x + box.width - other.x - other.width];
    const delta = Math.max(
      ...[...sides, box.y - other.y, box.height - other.height].map(Math.abs),
    );
    return delta > 0.01 ? [`${box.key} moved ${delta.toFixed(2)}px`] : [];
  });
}

/** Layout rules for every dialog on the page, whatever state it is in. */
function audit(page: Page) {
  return page.evaluate(() => {
    const view = globalThis.window;
    const problems: string[] = [];
    const ends = (element: Element) => {
      const range = view.document.createRange();
      range.selectNodeContents(element);
      return [...range.getClientRects()].filter((rect) => rect.width > 0);
    };
    for (const frame of view.document.querySelectorAll(
      "[data-proof-frame], [data-proof-static]",
    )) {
      const name =
        frame.getAttribute("data-proof-frame") ??
        frame.getAttribute("data-proof-static");
      const dialog = frame.querySelector(".th-dialog")!;
      const bounds = dialog.getBoundingClientRect();
      if (bounds.height > 800 - 64)
        problems.push(`${name}: ${bounds.height}px tall`);
      for (const element of dialog.querySelectorAll(
        "[data-one-line], .th-button__content, .th-dialog__status, .th-dl__term, .th-disclosure__summary, .th-choice__legend, .th-select__value",
      )) {
        const tops = ends(element).map((rect) => rect.top);
        const lines = tops.filter(
          (top, at) =>
            !tops.slice(0, at).some((seen) => Math.abs(seen - top) < 4),
        );
        if (!element.querySelector("button") && lines.length > 1)
          problems.push(
            `${name}: "${element.textContent?.slice(0, 32)}" wraps`,
          );
      }
      for (const element of dialog.querySelectorAll("*")) {
        const box = element.getBoundingClientRect();
        if (box.width === 0 || element.closest(".th-path, .th-choice__text"))
          continue;
        if (box.left < bounds.left - 0.5 || box.right > bounds.right + 0.5)
          problems.push(`${name}: ${element.className} spills out sideways`);
      }
      for (const error of dialog.querySelectorAll(".th-dialog__status-text"))
        if (error.scrollWidth > error.clientWidth && error.clientWidth > 1)
          problems.push(`${name}: “${error.textContent}” is cut`);
      for (const path of dialog.querySelectorAll(".th-path__tail > bdi")) {
        const tail = path.parentElement!.getBoundingClientRect();
        if (
          Math.max(...ends(path).map((rect) => rect.right)) >
          tail.right + 0.5
        )
          problems.push(`${name}: the end of ${path.textContent} is cut`);
      }
    }
    return problems;
  });
}

const browser = await chromium.launch({ channel: "chrome" });
const page = await browser.newPage({ viewport: { width: 1600, height: 800 } });
const failures = new Set<string>();
let measured = 0;
for (const theme of ["light", "dark"]) {
  await page.goto(`${base}/?theme=${theme}#dialogs`);
  await page.locator("[data-proof-dialog]").first().waitFor();
  await page.evaluate(() => globalThis.document.fonts.ready);
  for (const dialog of await page.locator("[data-proof-dialog]").all()) {
    const id = await dialog.getAttribute("data-proof-dialog");
    const click = (mode: string) =>
      dialog.locator(`[data-proof-mode="${mode}"]`).click();
    for (const frame of [`${id}-light`, `${id}-dark`]) {
      await click("default");
      const rest = await measure(page, frame);
      for (const mode of ["error", "default", "loading", "default"]) {
        await click(mode);
        for (const problem of moved(rest, await measure(page, frame)))
          failures.add(`${frame} after ${mode}: ${problem}`);
        measured += 1;
      }
    }
    for (const mode of await dialog.locator("[data-proof-mode]").all()) {
      await mode.click();
      for (const problem of await audit(page)) failures.add(problem);
    }
    await click("default");
  }
}
await browser.close();
if (failures.size) {
  console.error([...failures].join("\n"));
  process.exit(1);
}
console.log(
  `${measured} state changes measured in light and dark. No size change or button move, no wrap, spill or cut.`,
);
