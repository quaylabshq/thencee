// Screenshots the Library options frames in a running gallery, in light and dark.
// Each option at its opening type, A, C and D on Skills to show the action that changes, D searching and D's row
// click, and the sidebar before and after.
// Usage: bun packages/thencee-ui/scripts/capture-library-options.ts <gallery url> <output folder>
import { chromium, type Page } from "@playwright/test";

const [base = "http://127.0.0.1:5180", out = "."] = process.argv.slice(2);
const options = ["a", "b", "c", "d"];

const frame = (page: Page, option: string) =>
  page.locator(`[data-proof="library-${option}"]`);

async function shoot(page: Page, option: string, name: string) {
  await page.mouse.move(0, 0);
  await page.evaluate(() =>
    (globalThis.window.document.activeElement as HTMLElement | null)?.blur(),
  );
  await frame(page, option).screenshot({ path: `${out}/${name}.png` });
  console.log(`${name}.png`);
}

const browser = await chromium.launch({ channel: "chrome" });
const page = await browser.newPage({
  viewport: { width: 1600, height: 1000 },
  deviceScaleFactor: 2,
});
for (const theme of ["light", "dark"]) {
  await page.goto(`${base}/?theme=${theme}#library-options`);
  await page.waitForSelector('[data-proof="library-d"]');
  await page.evaluate(() => globalThis.window.document.fonts.ready);
  await page
    .locator(".g-options-sidebars")
    .screenshot({ path: `${out}/sidebars--${theme}.png` });
  console.log(`sidebars--${theme}.png`);
  for (const option of options)
    await shoot(page, option, `option-${option}--${theme}`);
  for (const option of ["a", "c", "d"]) {
    const skills = frame(page, option)
      .locator("[data-proof-switch], .th-sidebar__item")
      .filter({ hasText: /^Skills/ })
      .first();
    await skills.click();
    await shoot(page, option, `option-${option}--skills--${theme}`);
  }
  await frame(page, "d").locator("input").fill("sync");
  await shoot(page, "d", `option-d--search--${theme}`);
  await frame(page, "d")
    .locator("[data-proof-switch]")
    .filter({ hasText: /^Memories/ })
    .click();
  await frame(page, "d").locator("[data-proof-open]").click();
  await shoot(page, "d", `option-d--detail--${theme}`);
}
await browser.close();
