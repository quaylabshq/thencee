import { expect, test } from "./support/test.js";
import { requestFixture, requestTitle } from "./fixtures/inbox-request.js";

test("the Inbox groups conversations and requests together, with progress and workload on the side", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await requestFixture(page);
  const list = page.getByRole("complementary", { name: "Inbox work" });
  const row = list.getByRole("button", {
    name: new RegExp("^" + requestTitle),
  });
  await expect(row).toHaveCount(1);
  await expect(list.getByRole("heading", { name: /^Needs you/ })).toBeVisible();
  await expect(
    list.getByRole("list", { name: "Needs you" }).getByRole("button"),
  ).toContainText(requestTitle);
  await expect(page.getByRole("button", { name: /^Requests/ })).toHaveCount(0);
  await row.click();
  const reader = page.getByRole("region", { name: "Reading pane" });
  const panel = page.getByRole("region", { name: "Work progress" });
  await expect(
    reader.getByRole("heading", { name: requestTitle }),
  ).toBeVisible();
  await expect(panel).toBeHidden();
  const before = await reader.boundingBox();
  await page
    .getByRole("button", { name: /^(Work details|Review decision)$/ })
    .click();
  expect(await reader.boundingBox()).toEqual(before);
  await expect(
    panel.getByText("Decision needed", { exact: true }).first(),
  ).toBeVisible();
  await expect(row).toHaveAttribute("aria-current", "true");
  await panel.getByRole("button", { name: "Details", exact: true }).click();
  await expect(panel.getByText("Work context", { exact: true })).toBeVisible();
  await page
    .getByRole("button", { name: "Agent workload", exact: true })
    .first()
    .click();
  const workload = page.getByRole("complementary", { name: "Agent workload" });
  await expect(workload).toBeVisible();
  await expect(
    reader.getByRole("heading", { name: requestTitle }),
  ).toBeVisible();
  await list
    .getByRole("group", { name: "Work status" })
    .getByRole("button", { name: "Working", exact: true })
    .click();
  await expect(row).toHaveCount(0);
  await list
    .getByRole("group", { name: "Work status" })
    .getByRole("button", { name: "All", exact: true })
    .click();
  await list
    .getByRole("textbox", { name: "Search work" })
    .fill("does not exist");
  await expect(list.getByText("No matching work")).toBeVisible();
  await list.getByRole("textbox", { name: "Search work" }).clear();
  await row.click();
  await expect(panel).toBeHidden();
  await page
    .getByRole("button", { name: /^(Work details|Review decision)$/ })
    .click();
  await expect(panel).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
});

test("the experimental board supports light appearance and restores the app appearance when leaving", async ({
  page,
}) => {
  await requestFixture(page);
  await page.getByRole("button", { name: /^Try a teammate/ }).click();
  await page.getByRole("button", { name: "Use light appearance" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.getByRole("button", { name: "Use dark appearance" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.getByRole("button", { name: "Use light appearance" }).click();
  await page.getByRole("button", { name: "Home", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
});
