import { test, expect, type Page } from "./support/test.js";
import { detailGalleryFixture } from "./fixtures/detail-gallery.js";
import { resourceLibraryFixture } from "./fixtures/resource-library.js";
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

test("startup reaches the welcome screen on the macOS 12.0 API baseline", async ({
  page,
}) => {
  await removeNewerApis(page);
  await startupFixture(page);
  expect(await page.evaluate(() => typeof [].at)).toBe("undefined");
  await expect(
    page.getByRole("button", { name: "Sign In", exact: true }),
  ).toBeEnabled();
  await expect(
    page.getByRole("heading", { name: "Get started with Orka" }),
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

test("Permissions can save and resolve a conflict on the macOS 12.0 API baseline", async ({
  page,
}) => {
  await removeNewerApis(page, true);
  const settings = await settingsFixture(page, {
    policyFailure: "conflict",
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
  const access = settings.getByRole("combobox", {
    name: "Member default memory access",
  });
  await access.click();
  await page.getByRole("option", { name: "No access", exact: true }).click();

  const save = settings.getByRole("button", {
    name: "Save changes",
    exact: true,
  });
  await save.click();
  const review = page.getByRole("dialog", {
    name: "Review latest permissions",
  });
  await expect(review).toBeVisible();
  await review.getByRole("button", { name: "Use reviewed values" }).click();
  await expect(
    settings.getByRole("combobox", {
      name: "Admin Skills access",
      exact: true,
    }),
  ).toContainText("Read only");
  await expect(access).toContainText("No access");
  await save.click();
  await expect(settings.getByText("Permissions saved.")).toBeVisible();

  const operations = (await settingsCalls(page))
    .filter((call) => call.args.action === "save-role-policy")
    .map((call) => call.args.input.operationId);
  expect(operations).toHaveLength(2);
  expect(new Set(operations).size).toBe(2);
  for (const operation of operations) {
    expect(operation).toMatch(
      /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/,
    );
  }
});

test("item menus open and run an action on the macOS 12.0 API baseline", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await removeNewerApis(page);
  // Count calls to the app's Object.hasOwn polyfill so the menu's own use shows up.
  await page.addInitScript(() => {
    const counter = window as unknown as { hasOwnCalls: number };
    counter.hasOwnCalls = 0;
    Object.defineProperty(Object, "hasOwn", {
      value(object: object, key: PropertyKey) {
        counter.hasOwnCalls++;
        return Object.prototype.hasOwnProperty.call(object, key);
      },
      configurable: true,
      writable: true,
    });
  });
  await resourceLibraryFixture(page, { emptyLocal: true });
  expect(await page.evaluate(() => typeof [].at)).toBe("undefined");
  await page.getByRole("button", { name: /^Plans/ }).click();
  const calls = () =>
    page.evaluate(
      () => (window as unknown as { hasOwnCalls: number }).hasOwnCalls,
    );
  const before = await calls();
  await page
    .getByRole("table")
    .locator("tbody tr")
    .filter({
      has: page.getByRole("button", { name: "My shared plan", exact: true }),
    })
    .click({ button: "right", position: { x: 8, y: 8 } });
  const menu = page.getByRole("menu");
  await expect(
    menu.getByRole("menuitem", { name: "Open", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await page
    .getByRole("button", { name: "Actions for My shared plan", exact: true })
    .click();
  await expect(
    menu.getByRole("menuitem", { name: "Open", exact: true }),
  ).toBeVisible();
  console.log(`Object.hasOwn calls while opening: ${(await calls()) - before}`);
  await menu.getByRole("menuitem", { name: "Open", exact: true }).click();
  await expect(
    page.getByRole("region", { name: "Plan details", exact: true }),
  ).toBeVisible();
  expect(errors).toEqual([]);
});
