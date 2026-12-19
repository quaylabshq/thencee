import { settingsFixture } from "./fixtures/settings.js";
import { expect, test, type Page } from "./support/test.js";

const root = (page: Page) => page.locator("html");

/** Records the theme the root carries when it is first set, and whether the body existed yet. */
async function recordFirstTheme(page: Page) {
  await page.addInitScript(() => {
    const observer = new MutationObserver(() => {
      (window as unknown as { firstTheme: unknown }).firstTheme = {
        theme: document.documentElement.dataset.theme,
        beforeBody: document.body === null,
      };
      observer.disconnect();
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
  });
}

test("the theme follows the system until a choice is saved, then keeps it across reloads", async ({
  page,
}) => {
  await recordFirstTheme(page);
  const settings = await settingsFixture(page);
  await settings
    .getByRole("button", { name: "Appearance", exact: true })
    .click();
  const theme = settings.getByRole("group", { name: "Theme", exact: true });
  const option = (name: string) =>
    theme.getByRole("button", { name, exact: true });

  await expect(option("System")).toHaveAttribute("aria-pressed", "true");
  await expect(root(page)).toHaveAttribute("data-theme", "dark");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(root(page)).toHaveAttribute("data-theme", "light");
  await expect(root(page)).toHaveCSS("color-scheme", "light");

  await page.emulateMedia({ colorScheme: "dark" });
  await option("Light").click();
  await expect(option("Light")).toHaveAttribute("aria-pressed", "true");
  await expect(root(page)).toHaveAttribute("data-theme", "light");
  await expect(root(page)).toHaveCSS("color-scheme", "light");

  await page.reload();
  expect(await page.evaluate(() => (window as any).firstTheme)).toEqual({
    theme: "light",
    beforeBody: true,
  });
  await expect(root(page)).toHaveAttribute("data-theme", "light");

  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await settings
    .getByRole("button", { name: "Appearance", exact: true })
    .click();
  await expect(option("Light")).toHaveAttribute("aria-pressed", "true");
  await option("Dark").click();
  await expect(root(page)).toHaveAttribute("data-theme", "dark");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(root(page)).toHaveAttribute("data-theme", "dark");

  await option("System").click();
  await expect(root(page)).toHaveAttribute("data-theme", "light");
  expect(await page.evaluate(() => localStorage.getItem("theme"))).toBeNull();
});
