import { test, expect } from "./support/test.js";
import { settingsFixture } from "./fixtures/settings.js";

for (const [width, height] of [
  [1160, 768],
  [900, 640],
])
  test(`knowledge roles scroll to the last role control at ${width}`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height });
    const settings = await settingsFixture(page, {
      knowledgeRoles: "converted",
      manySeats: true,
    });
    await settings
      .getByRole("button", { name: "Permissions", exact: true })
      .click();
    const last = settings.getByRole("combobox", {
      name: "Role for Ethan Clarke",
      exact: true,
    });
    await expect(last).toBeEnabled();
    await expect(last).not.toBeInViewport();
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport({ ratio: 1 });
    await last.focus();
    await page.keyboard.press("Space");
    await expect(page.getByRole("option")).toHaveText([
      "Contributor",
      "Consumer",
    ]);
    await page.keyboard.press("Escape");
    await expect(last).toBeFocused();
    await page.screenshot({
      path: info.outputPath(`permissions-scrolled-${width}.png`),
    });
  });

test("expanded retained restrictions remain reachable in compact Settings", async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 640 });
  const settings = await settingsFixture(page);
  await page.evaluate(() => {
    (window as any).settingsCatalog.resourceRules = Array.from(
      { length: 30 },
      (_, index) => ({
        resourceId: `restricted-file-${index}`,
        userId: "member",
        rule: { mode: "hidden", create: "hidden" },
      }),
    );
  });
  await settings
    .getByRole("button", { name: "Permissions", exact: true })
    .click();
  await settings
    .getByText("Retained file and source restrictions (30)")
    .click();
  const last = settings
    .getByRole("listitem")
    .filter({ hasText: "restricted-file-29" });
  const panel = settings.locator(".settings-panel");
  const bounds = await panel.boundingBox();
  await page.mouse.move(bounds!.x + 10, bounds!.y + 40);
  await expect(async () => {
    await page.mouse.wheel(0, 900);
    await expect(last).toBeInViewport({ ratio: 1, timeout: 100 });
  }).toPass({ timeout: 10000 });
  expect(await panel.evaluate((element) => element.scrollTop)).toBeGreaterThan(
    0,
  );
  await expect(last).toBeInViewport({ ratio: 1 });
});
