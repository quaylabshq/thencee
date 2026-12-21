import { expect, test } from "./support/test.js";
import { settingsFixture } from "./fixtures/settings.js";

test("Settings opens over the current page and returns to it", async ({
  page,
}) => {
  await settingsFixture(page, { openSettings: false });
  const library = page.getByRole("button", { name: "Library", exact: true });
  await library.click();
  await expect(library).toHaveAttribute("aria-current", "page");

  await page.keyboard.press("Meta+,");
  const settings = page.getByRole("dialog", { name: "Settings", exact: true });
  await expect(
    settings.getByRole("button", { name: "Profile", exact: true }),
  ).toBeFocused();
  await expect(page.locator("main")).toContainText("Library");

  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
  await expect(library).toHaveAttribute("aria-current", "page");
});

test("a click outside closes Settings, and asks first with unsaved edits", async ({
  page,
}) => {
  const settings = await settingsFixture(page);
  await settings.getByRole("button", { name: "General", exact: true }).click();
  const name = settings.getByRole("textbox", { name: "Project name" });
  const saved = await name.inputValue();
  await name.fill("Renamed");

  await page.mouse.click(12, 400);
  const guard = page.getByRole("dialog", { name: "Save your changes?" });
  await guard.getByRole("button", { name: "Stay", exact: true }).click();
  await expect(name).toHaveValue("Renamed");

  await page.keyboard.press("Escape");
  await expect(guard).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(guard).toHaveCount(0);
  await expect(settings).toBeVisible();

  await name.fill(saved);
  await page.mouse.click(12, 400);
  await expect(settings).toHaveCount(0);
});

test("keyboard users can reach a visible close button", async ({ page }) => {
  const settings = await settingsFixture(page);
  const close = settings.getByRole("button", { name: "Close settings" });
  await expect(close).toHaveCSS("opacity", "0");
  await settings.getByRole("button", { name: "General", exact: true }).focus();
  await page.keyboard.press("Shift+Tab");
  await expect(close).toBeFocused();
  await expect(close).toHaveCSS("opacity", "1");
  await page.keyboard.press("Enter");
  await expect(settings).toHaveCount(0);
});

test("the project menu opens the current project's settings", async ({
  page,
}) => {
  await settingsFixture(page, { openSettings: false });
  const picker = page.getByRole("combobox", { name: "Select project" });
  const row = page.getByRole("button", {
    name: "Project settings",
    exact: true,
  });
  const settings = page.getByRole("dialog", { name: "Settings", exact: true });
  const general = settings.getByRole("heading", { name: "General", level: 2 });

  await picker.click();
  await row.click();
  await expect(general).toBeVisible();
  await expect(
    settings.getByRole("navigation", { name: "Settings sections" }),
  ).toContainText("Orka");

  await page.keyboard.press("Escape");
  await expect(settings).toBeHidden();
  await picker.focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Tab");
  await expect(row).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(general).toBeVisible();
});
