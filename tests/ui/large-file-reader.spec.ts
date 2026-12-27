import { expect, test } from "./support/test.js";
import { detailGalleryFixture } from "./fixtures/detail-gallery.js";
import { detail, rail, skillFixture } from "./fixtures/skill-detail.js";

const body =
  "\n# Verification guide\n\n" +
  "## Checkpoints\r\n\r\n- Record the **result** and verify the next step.\r\n".repeat(
    15_000,
  ) +
  "Last line with café and 😀.\n";
const memory =
  "---\r\nowner: Release team\r\n---\r\n" +
  body.replace("Verification guide", "Verification guide at 870px");
const skill =
  "---\nname: verification-guide\ndescription: Verify the checklist.\n---\n" +
  body;

test("large memory opens completely, scrolls to the end and retains a small change’s marks", async ({
  page,
}) => {
  const view = await detailGalleryFixture(page, {
    kind: "memory",
    content: memory,
  });
  const text = view.getByLabel("Plain text").locator("pre");
  await expect(text).toBeVisible();
  expect(await text.textContent()).toBe(memory);
  await expect(
    view.getByText(/Large file. Showing the full text/),
  ).toBeVisible();
  await expect(
    view.getByRole("button", { name: "Formatted", exact: true }),
  ).toBeDisabled();
  await expect(
    view.getByRole("button", { name: "Markdown", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    view.getByRole("article", { name: "Rendered Markdown" }),
  ).toHaveCount(0);
  const reader = view.locator(".detail-reader");
  const height = await reader.evaluate((node) => node.scrollHeight);
  await text.locator(".large-file-chunk").first().click();
  await page.keyboard.press("End");
  await expect
    .poll(() =>
      reader.evaluate(
        (node) => node.scrollHeight - node.clientHeight - node.scrollTop,
      ),
    )
    .toBeLessThan(3);
  const lastChunk = text.locator(".large-file-chunk").last();
  await expect(lastChunk).toBeInViewport();
  const lastLine = await lastChunk.evaluate((node) => {
    const range = document.createRange();
    const last = node.firstChild!;
    const end = last.textContent!.length - 1;
    range.setStart(last, end - 1);
    range.setEnd(last, end);
    return range.getBoundingClientRect().bottom;
  });
  expect(lastLine).toBeLessThanOrEqual(
    (await reader.boundingBox())!.y + (await reader.boundingBox())!.height,
  );
  await reader.evaluate((node) => node.scrollBy(0, -160));
  await expect
    .poll(() =>
      reader.evaluate(
        (node) => node.scrollHeight - node.clientHeight - node.scrollTop,
      ),
    )
    .toBeCloseTo(160, 0);
  expect(await reader.evaluate((node) => node.scrollHeight)).toBe(height);
  const end = await lastChunk.evaluate((node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    return selection?.toString();
  });
  expect(end).toContain("Last line with café and 😀.");
  const selected = await text.evaluate((node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    const value = selection?.toString();
    selection?.removeAllRanges();
    return value;
  });
  // Chromium omits the final line break from a visual selection.
  expect(selected?.replace(/\n?$/, "\n")).toBe(memory);
  await view.getByRole("button", { name: "View changes" }).click();
  const diff = view.locator("diffs-container");
  await expect(
    diff.locator('[data-line][data-line-type="change-deletion"]'),
  ).toHaveText(/960px/);
  await expect(
    diff.locator('[data-line][data-line-type="change-addition"]'),
  ).toHaveText(/870px/);
  await expect(view.getByText(/Changes aren’t highlighted/)).toHaveCount(0);
});

test("large skill preserves frontmatter, falls back for a rewrite and restores normal file previews", async ({
  page,
}) => {
  const before = "Previous document.\n".repeat(50_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await skillFixture(page, {
    skillContent: skill,
    previousContent: before,
    files: ["SKILL.md", "references/checklist.md", "scripts/candidates.sh"],
    fileContents: { "references/checklist.md": "# Small checklist" },
  });
  const view = detail(page);
  expect(await view.getByLabel("Plain text").locator("pre").textContent()).toBe(
    skill,
  );
  await expect(
    view.getByRole("button", { name: "Formatted", exact: true }),
  ).toBeDisabled();
  const menu = page.getByRole("button", {
    name: "More skill actions",
    exact: true,
  });
  await menu.click();
  await expect(
    page.getByRole("menuitem", { name: "Copy file content", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("menuitem", { name: "Show Markdown", exact: true }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");
  await view.getByRole("button", { name: "View changes" }).click();
  await expect(
    view.getByText(/Changes aren’t highlighted for this comparison/),
  ).toBeVisible();
  expect(
    await view
      .getByRole("region", { name: "Before text", exact: true })
      .textContent(),
  ).toBe(before);
  expect(
    await view
      .getByRole("region", { name: "After text", exact: true })
      .textContent(),
  ).toBe(skill);
  await view.getByRole("button", { name: "Show content" }).click();
  await rail(page)
    .locator(".detail-file")
    .filter({ hasText: "references/checklist.md" })
    .click();
  await expect(
    view.getByRole("heading", { name: "Small checklist" }),
  ).toBeVisible();
  await expect(
    view.getByRole("button", { name: "Formatted", exact: true }),
  ).toBeEnabled();
  await menu.click();
  await expect(
    page.getByRole("menuitem", { name: "Show Markdown", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await rail(page)
    .locator(".detail-file")
    .filter({ hasText: "scripts/candidates.sh" })
    .click();
  await expect(view.locator(".source-card-type")).toHaveText("Shell script");
  await expect(view.getByText(/Large file/)).toHaveCount(0);
  await rail(page)
    .locator(".detail-file")
    .filter({ hasText: "SKILL.md" })
    .click();
  await expect(view.getByLabel("Plain text")).toBeVisible();
});

test("a 2,105-line list still opens formatted", async ({ page }) => {
  const view = await detailGalleryFixture(page, {
    kind: "memory",
    content: "- checklist\n".repeat(2_105),
  });
  await expect(
    view.getByRole("article", { name: "Rendered Markdown" }),
  ).toBeVisible();
  await expect(view.getByRole("listitem")).toHaveCount(2_105);
  await expect(
    view.getByRole("button", { name: "Formatted", exact: true }),
  ).toBeEnabled();
});
