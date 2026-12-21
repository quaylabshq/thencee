import { test, expect, type Page } from "./support/test.js";
import { detailGalleryFixture } from "./fixtures/detail-gallery.js";
import { settingsCalls, settingsFixture } from "./fixtures/settings.js";
import { startupFixture } from "./fixtures/startup.js";

function removeNewerApis(page: Page, bridgeUsesStructuredClone = false) {
  return page.addInitScript((bridgeUsesStructuredClone) => {
    const newerApis = [
      [Object, "hasOwn"],
      [Object, "groupBy"],
      [Map, "groupBy"],
      [Array, "fromAsync"],
      [Promise, "withResolvers"],
      [Crypto.prototype, "randomUUID"],
      [Array.prototype, "at"],
      [String.prototype, "at"],
      [Array.prototype, "findLast"],
      [Array.prototype, "findLastIndex"],
      [Array.prototype, "toSorted"],
      [Array.prototype, "toReversed"],
      [Array.prototype, "toSpliced"],
    ] as const;
    for (const [owner, name] of newerApis) Reflect.deleteProperty(owner, name);
    if (!bridgeUsesStructuredClone) {
      Reflect.deleteProperty(globalThis, "structuredClone");
    }
  }, bridgeUsesStructuredClone);
}

test("startup reaches sign-in on the macOS 12.0 API baseline", async ({
  page,
}) => {
  await removeNewerApis(page);
  await startupFixture(page);
  expect(await page.evaluate(() => typeof [].at)).toBe("undefined");
  await expect(
    page.getByRole("button", { name: "Continue with email" }),
  ).toBeEnabled();
  await expect(
    page.getByRole("heading", { name: "Sign in to Thencee" }),
  ).toBeVisible();
});

test("a Markdown memory renders when WebKit has no native Object.hasOwn", async ({
  page,
}) => {
  await removeNewerApis(page);
  const view = await detailGalleryFixture(page, {
    kind: "memory",
    content: "# Release handoff\n\nRun the checks before handing off.",
  });
  const markdown = view.getByRole("article", { name: "Rendered Markdown" });
  await expect(
    markdown.getByRole("heading", { name: "Release handoff", exact: true }),
  ).toBeVisible();
  await expect(markdown).toContainText("Run the checks before handing off.");
  expect(
    await page.evaluate(() => {
      const key = Symbol();
      const item = { __proto__: { inherited: true }, [key]: true };
      return [Object.hasOwn(item, key), Object.hasOwn(item, "inherited")];
    }),
  ).toEqual([true, false]);
});

test("the Owner can review knowledge roles on the macOS 12.0 API baseline", async ({
  page,
}) => {
  await removeNewerApis(page, true);
  const settings = await settingsFixture(page, {
    knowledgeRoles: "unconverted",
    withoutStructuredClone: true,
  });
  expect(
    await page.evaluate(() => [
      typeof crypto.randomUUID,
      typeof structuredClone,
    ]),
  ).toEqual(["undefined", "undefined"]);
  await settings
    .getByRole("button", { name: "Permissions", exact: true })
    .click();
  await settings
    .getByRole("button", { name: "Review roles", exact: true })
    .click();
  const review = page.getByRole("dialog", {
    name: "Review roles",
    exact: true,
  });
  await expect(review).toBeVisible();
  await review.getByRole("checkbox").check();
  await review
    .getByRole("button", { name: "Confirm roles", exact: true })
    .click();
  await expect(
    settings.getByRole("list", { name: "Roles", exact: true }),
  ).toBeVisible();

  const operations = (await settingsCalls(page))
    .filter((call) => call.args.action === "knowledge-roles-confirm")
    .map((call) => call.args.input.operationId);
  expect(operations).toHaveLength(1);
  expect(operations[0]).toMatch(
    /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/,
  );
});
