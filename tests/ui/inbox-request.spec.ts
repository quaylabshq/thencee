import { expect, test, type Page } from "./support/test.js";
import {
  brief,
  requestFixture,
  requestWork,
} from "./fixtures/inbox-request.js";
import type { InboxFixture } from "./fixtures/inbox.js";

async function open(
  page: Page,
  work: Record<string, unknown> | null = requestWork,
) {
  await requestFixture(page, work);
  await page.getByRole("button", { name: /^Try a teammate/ }).click();
  await expect(
    page.getByRole("heading", { name: /Try a teammate/ }).first(),
  ).toBeVisible();
}
async function changes(page: Page) {
  return page.evaluate(() =>
    (window as unknown as InboxFixture).inboxState.calls
      .filter((entry) => ["work", "reply", "update"].includes(entry.action))
      .map((entry) => entry.input),
  );
}
test("one request exposes matching owner and agent checkpoints, with private decisions", async ({
  page,
}) => {
  await open(page);
  await expect(
    page.getByRole("button", { name: "Progress 0 of 4" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Agent view" }).click();
  await expect(page.getByText("request_decision")).toBeVisible();
  await page.getByRole("button", { name: "View payload" }).click();
  await expect(page.getByRole("dialog")).toContainText(
    "Local and hosted use required",
  );
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Your view", exact: true }).click();
  await page.getByRole("button", { name: "Allow within limits" }).click();
  await page.getByLabel("Details and limits").fill("Read only");
  await page.getByLabel("Keep on hold", { exact: true }).fill("No storage");
  await page.getByRole("button", { name: "Send answer" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Queued" }),
  ).toBeVisible();
  expect(await changes(page)).toEqual([
    expect.objectContaining({
      action: "answer",
      answer: "Allow within limits",
      detail: "Read only",
      hold: "No storage",
      version: 3,
      workId: requestWork.id,
    }),
  ]);
});
test("review and assign explicit criteria before pickup", async ({ page }) => {
  await open(page, null);
  await page.getByRole("button", { name: "Assign to Review agent" }).click();
  await page.getByLabel("Target", { exact: true }).fill("Review");
  await page.getByLabel("Checklist", { exact: true }).fill("Review\nReport");
  await page.getByRole("button", { name: "Send to agent" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await changes(page)).toEqual([
    expect.objectContaining({
      action: "start",
      workerId: requestWork.workerId,
      checklist: ["Review", "Report"],
      target: "Review",
      expectedRevision: 1,
    }),
  ]);
});
test("replace a decision by ID without altering the source discussion", async ({
  page,
}) => {
  await open(page);
  await page.getByRole("button", { name: "Decisions 1" }).click();
  await page.getByRole("button", { name: "Replace decision" }).click();
  await page.getByLabel("Private answer").fill("Test both first");
  await page.getByRole("button", { name: "Replace decision" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await changes(page)).toEqual([
    expect.objectContaining({
      action: "edit",
      supersedes: brief.decisions[0].id,
      answer: "Test both first",
    }),
  ]);
  await page.getByRole("button", { name: /Source thread/ }).click();
  await page.getByRole("button", { name: "Open source thread" }).click();
  await expect(page.locator(".inbox-post").first()).toBeVisible();
  await page.getByRole("button", { name: "Back to request" }).click();
  await expect(page.getByRole("button", { name: "Decisions 1" })).toBeVisible();
});
test("request filters, collapsible details and private notes", async ({
  page,
}) => {
  await requestFixture(page);
  await page.getByRole("button", { name: /^Requests/ }).click();
  await page.getByRole("button", { name: "Working", exact: true }).click();
  await expect(page.getByText("No requests here")).toBeVisible();
  await page.getByRole("button", { name: "Needs you", exact: true }).click();
  await page.getByRole("button", { name: /^Try a teammate/ }).click();
  await page.getByRole("button", { name: "Request details" }).click();
  await expect(page.getByRole("button", { name: "Decisions 1" })).toHaveCount(
    0,
  );
  await page
    .getByRole("textbox", { name: "Private note" })
    .fill("No extra access");
  await page.getByRole("button", { name: "Add private note" }).click();
  await expect(page.getByRole("textbox", { name: "Private note" })).toHaveValue(
    "",
  );
  expect(await changes(page)).toEqual([
    expect.objectContaining({
      action: "edit",
      note: "No extra access",
      version: 3,
    }),
  ]);
});
