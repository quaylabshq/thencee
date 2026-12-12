// E0 measurement probe: behaviours of the item menus that a library change must keep.
// Presses after a menu opens go through page.mouse at fixed points, as a person's would,
// so a backdrop that covers the page is measured rather than waited out.
import { test, expect, type Locator, type Page } from "./support/test.js";
import { resourceLibraryFixture } from "./fixtures/resource-library.js";

async function plans(page: Page, options = {}) {
  await resourceLibraryFixture(page, { emptyLocal: true, ...options });
  await page.getByRole("button", { name: /^Plans/ }).click();
  await expect(page.getByRole("table")).toBeVisible();
}

const row = (page: Page, name: string) =>
  page
    .locator("table tbody tr")
    .filter({ has: page.locator(`button.index-table-open[title="${name}"]`) });

const details = (page: Page) =>
  page.getByRole("region", { name: "Plan details", exact: true });

async function press(page: Page, target: Locator, button: "left" | "right") {
  const box = (await target.boundingBox())!;
  await page.mouse.click(box.x + 8, box.y + 8, { button });
}

test("right-clicking row B while row A's menu is open opens B's menu", async ({
  page,
}) => {
  await plans(page);
  await press(page, row(page, "My shared plan"), "right");
  await expect(page.getByRole("menu")).toBeVisible();
  await press(page, row(page, "Mira's plan"), "right");
  await expect(row(page, "Mira's plan")).toHaveAttribute(
    "data-item-menu-open",
    "",
  );
  await page.waitForTimeout(300);
  await expect(page.getByRole("menu")).toHaveCount(1);
  await expect(row(page, "My shared plan")).not.toHaveAttribute(
    "data-item-menu-open",
    "",
  );
});

test("Ctrl+click opens the row menu without opening the row", async ({
  page,
}) => {
  await plans(page);
  await row(page, "My shared plan").click({
    modifiers: ["Control"],
    position: { x: 8, y: 8 },
  });
  await expect(page.getByRole("menu")).toBeVisible();
  await expect(details(page)).toHaveCount(0);
});

test("a click inside the menu does not reach the row", async ({ page }) => {
  await plans(page);
  await press(page, row(page, "My shared plan"), "right");
  const menu = page.getByRole("menu");
  await menu.click({ position: { x: 2, y: 2 } });
  await expect(menu).toBeVisible();
  await expect(details(page)).toHaveCount(0);
});

for (const opener of ["context", "ellipsis"] as const) {
  test(`the press that dismisses the ${opener} menu does not activate what is under it`, async ({
    page,
  }) => {
    await plans(page);
    if (opener === "context")
      await press(page, row(page, "My shared plan"), "right");
    else
      await page
        .getByRole("button", {
          name: "Actions for My shared plan",
          exact: true,
        })
        .click();
    await expect(page.getByRole("menu")).toBeVisible();
    const target = page.locator(
      'button.index-table-open[title="Mira\'s plan"]',
    );
    await press(page, target, "left");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(details(page)).toHaveCount(0);
    await press(page, target, "left");
    await expect(details(page)).toBeVisible();
  });
}

test("Escape in a submenu closes the whole menu", async ({ page }) => {
  await resourceLibraryFixture(page, { emptyLocal: true });
  const home = page.getByRole("list", { name: "Recently updated resources" });
  const memory = home.locator('[data-resource-id="memory-own"]');
  await memory.click({ button: "right" });
  const more = page.getByRole("menuitem", { name: "More actions" });
  await more.focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("menu")).toHaveCount(2);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
});

test("the page scrolls under an open context menu", async ({ page }) => {
  await plans(page, { extraRows: 40 });
  const table = page.locator("table");
  await press(page, table.locator("tbody tr").first(), "right");
  await expect(page.getByRole("menu")).toBeVisible();
  const scroller = () =>
    table.evaluate((element) => {
      let node: HTMLElement | null = element.parentElement;
      while (node && node.scrollHeight <= node.clientHeight + 1)
        node = node.parentElement;
      return node?.scrollTop ?? -1;
    });
  const before = await scroller();
  const box = (await table.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 300);
  await page.mouse.wheel(0, 400);
  await expect.poll(scroller).toBeGreaterThan(before);
});

test("the page stays in the accessibility tree under an open context menu", async ({
  page,
}) => {
  await plans(page);
  await press(page, row(page, "My shared plan"), "right");
  await expect(page.getByRole("menu")).toBeVisible();
  await expect(page.getByRole("table")).toBeVisible();
});

test("Shift+F10 focuses the first item", async ({ page }) => {
  await plans(page);
  await page.getByRole("button", { name: "Mira's plan", exact: true }).focus();
  await page.keyboard.press("Shift+F10");
  await expect(
    page.getByRole("menuitem", { name: "Open", exact: true }),
  ).toBeFocused();
});

test("arrow keys skip a disabled item", async ({ page }) => {
  await resourceLibraryFixture(page, {
    privateCloud: true,
    privateSaving: false,
  });
  await page.getByRole("button", { name: /^Sessions/ }).click();
  await page
    .getByRole("button", { name: "Private session notes", exact: true })
    .focus();
  await page.keyboard.press("Shift+F10");
  const items = page.getByRole("menu").getByRole("menuitem");
  await expect(
    page.getByRole("menuitem", { name: "Save as Only me…" }),
  ).toBeDisabled();
  await page.getByRole("menuitem", { name: "Open", exact: true }).focus();
  const visited: string[] = [];
  for (let step = 0; step < (await items.count()); step++) {
    visited.push(
      await page.evaluate(() => document.activeElement?.textContent ?? ""),
    );
    await page.keyboard.press("ArrowDown");
  }
  expect(visited).toContain("Share with team…");
  expect(visited).not.toContain("Save as Only me…");
});

test("menu open latency from the press, in animation frames", async ({
  page,
}) => {
  await plans(page);
  const results: Record<string, number[]> = { context: [], ellipsis: [] };
  for (let run = 0; run < 5; run++)
    for (const kind of ["context", "ellipsis"] as const) {
      await page.evaluate(() => {
        const probe = window as unknown as { frames: number; done: boolean };
        probe.frames = -1;
        probe.done = false;
        document.addEventListener(
          "pointerdown",
          () => {
            probe.frames = 0;
            const tick = () => {
              if (document.querySelector("[role=menu]")) probe.done = true;
              else {
                probe.frames++;
                requestAnimationFrame(tick);
              }
            };
            requestAnimationFrame(tick);
          },
          { capture: true, once: true },
        );
      });
      const target =
        kind === "context"
          ? row(page, "My shared plan")
          : page.getByRole("button", {
              name: "Actions for My shared plan",
              exact: true,
            });
      const box = (await target.boundingBox())!;
      await page.mouse.move(box.x + 8, box.y + 8);
      await page.mouse.down({ button: kind === "context" ? "right" : "left" });
      await expect
        .poll(() =>
          page.evaluate(() => (window as unknown as { done: boolean }).done),
        )
        .toBe(true);
      await page.mouse.up({ button: kind === "context" ? "right" : "left" });
      results[kind].push(
        await page.evaluate(
          () => (window as unknown as { frames: number }).frames,
        ),
      );
      await page.keyboard.press("Escape");
      await expect(page.getByRole("menu")).toHaveCount(0);
    }
  console.log(
    `frames before the menu was in the DOM: ${JSON.stringify(results)}`,
  );
});
