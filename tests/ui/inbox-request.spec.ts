import { expect, test, type Page } from "./support/test.js";
import {
  brief,
  requestFixture,
  requestTitle,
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
test("request keeps Inbox and time above the canvas and the view switch at bottom right", async ({
  page,
}) => {
  await open(page);
  const canvas = page.locator(".request-body");
  const bar = page.getByRole("navigation", { name: "Request navigation" });
  const back = bar.getByRole("button", { name: "Back to Inbox" });
  const views = page
    .locator(".request-footer")
    .getByRole("group", { name: "Request perspective" });
  await expect(back).toHaveText("Inbox");
  await expect(back.locator("svg")).toHaveCount(0);
  const title = bar.locator('[aria-current="page"]');
  await expect(title).toHaveText(requestTitle);
  await expect(bar.locator("time")).toContainText("UTC");
  for (const width of [1280, 1160, 840]) {
    await page.setViewportSize({ width, height: 610 });
    for (const name of ["Agent view", "Your view"]) {
      await views.getByRole("button", { name }).click();
      await canvas.evaluate((el) => (el.scrollTop = el.scrollHeight));
      await expect(views).toBeInViewport({ ratio: 1 });
      await expect(bar.locator("time")).toBeInViewport({ ratio: 1 });
      await expect(back).toBeInViewport({ ratio: 1 });
      await expect(title).toBeInViewport({ ratio: 1 });
      const left = (await back.boundingBox())!;
      const date = (await bar.locator("time").boundingBox())!;
      const right = (await views.boundingBox())!;
      const crumb = (await title.boundingBox())!;
      expect(left.y + left.height).toBeLessThanOrEqual(crumb.y);
      expect(crumb.x + crumb.width).toBeLessThan(date.x + date.width);
      await expect(
        page.locator(".inbox-request").getByText(requestTitle, { exact: true }),
      ).toHaveCount(1);
      const body = (await canvas.boundingBox())!;
      expect(date.y + date.height).toBeLessThanOrEqual(body.y);
      expect(right.y).toBeGreaterThanOrEqual(body.y + body.height);
      expect(
        Math.abs(right.x + right.width - (date.x + date.width)),
      ).toBeLessThan(2);
    }
    await page.getByRole("button", { name: "Request details" }).click();
  }
  await back.click();
  await expect(views).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: /^Try a teammate/ }),
  ).toBeVisible();
});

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
  await page.locator("summary", { hasText: "Details and limits" }).click();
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
  await page
    .getByRole("textbox", { name: "Private answer" })
    .fill("Test both first");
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

test("an event releases the worker without asking for an owner decision", async ({
  page,
}) => {
  await open(page, {
    ...requestWork,
    status: "blocked",
    brief: {
      ...brief,
      prompt: { kind: "event", title: "Wait for release" },
      operation: "wait_for_event",
      nextOwner: requestWork.workerName,
    },
  });
  await expect(
    page.getByText("Wait for release", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Answer privately" }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Agent view" }).click();
  await expect(page.getByText("wait_for_event")).toBeVisible();
  await expect(page.getByText("Waiting on you")).toHaveCount(0);
});
test("editing limits does not replace the existing checklist", async ({
  page,
}) => {
  await open(page);
  await page.getByRole("button", { name: "Request brief" }).click();
  await page.getByRole("button", { name: "Edit brief" }).click();
  await page.getByLabel("Limits", { exact: true }).fill("Check public links");
  await page.getByRole("button", { name: "Save brief" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const [edit] = await changes(page);
  expect(edit).toMatchObject({ action: "edit", limits: "Check public links" });
  expect(edit).not.toHaveProperty("checklist");
});
test("notes and confirmations survive a newer checkpoint without authorizing it", async ({
  page,
}) => {
  await open(page, { ...requestWork, question: "Confirm both scopes?" });
  const draft = page.getByRole("textbox", { name: "Private note" });
  await draft.fill("My draft");
  await page.getByRole("button", { name: "Allow within limits" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Confirm both scopes?");
  await page.getByRole("textbox", { name: "Private answer" }).fill("My limits");
  await page.evaluate(() => {
    const data = (window as unknown as InboxFixture).inboxState.workers!;
    data.work!.version = 4;
    window.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(dialog).toContainText("The request changed", { timeout: 12000 });
  await expect(
    page.getByRole("textbox", { name: "Private answer" }),
  ).toHaveValue("My limits");
  await expect(
    page.getByRole("button", { name: "Send answer" }),
  ).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(draft).toHaveValue("My draft");
  expect(await changes(page)).toEqual([]);
});

test("draft preview is distinct from a decision and requires review of the actual question", async ({
  page,
}) => {
  await open(page, {
    ...requestWork,
    question: "Return only the proposal?",
    brief: {
      ...brief,
      draft: "Proposed change",
      prompt: {
        kind: "decision",
        title: "Check destination",
        options: ["Review draft", "Keep private"],
      },
    },
  });
  await page.getByRole("button", { name: "Review draft", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Return only the proposal?");
  await expect(dialog).toContainText("Proposed change");
  expect(await changes(page)).toEqual([]);
});

test("a long choice wraps inside its button", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 640 });
  const choice =
    "Allow the investigation within the current access limits and stop before anything changes in storage, permissions or billing";
  await open(page, {
    ...requestWork,
    brief: {
      ...brief,
      prompt: { ...brief.prompt, options: [choice, "Keep on hold"] },
    },
  });
  const button = page.getByRole("button", { name: choice, exact: true });
  const room = await button.evaluate((element) => {
    const text = document.createRange();
    text.selectNodeContents(element);
    const inner = text.getBoundingClientRect();
    const outer = element.getBoundingClientRect();
    return {
      wraps: inner.height > 24,
      top: inner.top - outer.top,
      bottom: outer.bottom - inner.bottom,
    };
  });
  expect(room.wraps).toBe(true);
  expect(room.top).toBeGreaterThanOrEqual(4);
  expect(room.bottom).toBeGreaterThanOrEqual(4);
  for (const link of await page.locator(".request-section-link").all()) {
    const size = (await link.boundingBox())!;
    expect(size.height).toBeGreaterThanOrEqual(28);
    expect(size.height).toBeLessThanOrEqual(40);
  }
});

test("a pending private decision opens without fetching the retired conversation", async ({
  page,
}) => {
  await requestFixture(page, {
    ...requestWork,
    title: "Private request",
    goal: "",
    summary: undefined,
    decisionOnly: true,
    brief: { prompt: brief.prompt, nextOwner: "You" },
  });
  await page.evaluate(() => {
    const state = (window as unknown as InboxFixture).inboxState;
    state.readFailures.read = "unavailable";
    const { id, projectId, status, revision, claimedByYou } = state.items[0];
    Object.assign(state.workers!, {
      decisionContext: { id, projectId, status, revision, claimedByYou },
    });
  });
  await page.getByRole("button", { name: /^Requests/ }).click();
  await page.getByRole("button", { name: /^Private request/ }).click();
  await expect(
    page.getByRole("heading", { name: "Private request" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Request details" }),
  ).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Agent view" })).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Private note" })).toHaveCount(
    0,
  );
  await expect(page.getByText(requestTitle)).toHaveCount(0);
  expect(
    await page.evaluate(() =>
      (window as unknown as InboxFixture).inboxState.calls.filter(
        ({ action }) => ["read", "replies", "image"].includes(action),
      ),
    ),
  ).toEqual([]);
  await page.getByRole("button", { name: "Keep on hold" }).click();
  await page.getByRole("button", { name: "Send answer" }).click();
  await expect
    .poll(() => changes(page))
    .toEqual([
      expect.objectContaining({
        action: "answer",
        answer: "Keep on hold",
        workId: requestWork.id,
      }),
    ]);
});
