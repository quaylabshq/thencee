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
  await page
    .getByRole("button", { name: /^(Work details|Review decision)$/ })
    .click();
}
async function changes(page: Page) {
  return page.evaluate(() =>
    (window as unknown as InboxFixture).inboxState.calls
      .filter((entry) => ["work", "reply", "update"].includes(entry.action))
      .map((entry) => entry.input),
  );
}
test("conversation stays in the center while work tabs and sync controls stay on the side", async ({
  page,
}) => {
  await open(page);
  const panel = page.getByRole("region", { name: "Work progress" });
  const canvas = panel.locator(".work-panel-body");
  const reader = page.getByRole("region", { name: "Reading pane" });
  const views = panel.getByRole("group", { name: "Work progress view" });
  for (const width of [1280, 1160]) {
    await page.setViewportSize({ width, height: 610 });
    for (const name of ["Progress", "Details", "Agent view"]) {
      await views.getByRole("button", { name, exact: true }).click();
      await canvas.evaluate((el) => (el.scrollTop = el.scrollHeight));
      await expect(views).toBeInViewport();
      await expect(
        panel.getByRole("button", { name: "Synced work state" }),
      ).toBeInViewport();
      await expect(
        reader.getByRole("heading", { name: requestTitle }),
      ).toBeVisible();
      const panelBox = (await panel.boundingBox())!;
      const readerBox = (await reader.boundingBox())!;
      expect(panelBox.x).toBeLessThan(readerBox.x + readerBox.width);
      expect(panelBox.x + panelBox.width).toBeLessThanOrEqual(
        readerBox.x + readerBox.width + 1,
      );
    }
  }
  await panel.getByRole("button", { name: "Close work progress" }).click();
  await expect(panel).toBeHidden();
  await expect(
    reader.getByRole("heading", { name: requestTitle }),
  ).toBeVisible();
});

test("one request exposes matching owner and agent checkpoints, with private decisions", async ({
  page,
}) => {
  await open(page);
  await expect(
    page.getByRole("progressbar", { name: "Completed checkpoints" }).last(),
  ).toBeVisible();
  await page.getByRole("button", { name: "Agent view" }).click();
  await expect(page.getByText("request_decision")).toBeVisible();
  await page.getByRole("button", { name: "View payload" }).click();
  await expect(page.getByRole("dialog")).toContainText(
    "Local and hosted use required",
  );
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Progress", exact: true }).click();
  await page.getByRole("button", { name: "Review options" }).click();
  await page.getByRole("radio", { name: "Allow within limits" }).check();
  await page.locator("summary", { hasText: "Details and limits" }).click();
  await page.getByLabel("Details and limits").fill("Read only");
  await page
    .getByRole("textbox", { name: "Keep on hold", exact: true })
    .fill("No storage");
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
test("assign a selected agent with one instructions field", async ({
  page,
}) => {
  await open(page, null);
  await page.getByRole("button", { name: "Assign agent", exact: true }).click();
  await page
    .getByLabel("Instructions", { exact: true })
    .fill("Review and report.");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Assign", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await changes(page)).toEqual([
    expect.objectContaining({
      action: "start",
      workerId: requestWork.workerId,
      goal: "Review and report.",
      expectedRevision: 1,
    }),
  ]);
});
test("replace a decision by ID without altering the source discussion", async ({
  page,
}) => {
  await open(page);
  await page.getByRole("button", { name: "Details", exact: true }).click();
  await page.getByRole("button", { name: "Decisions", exact: true }).click();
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
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator(".inbox-post").first()).toBeVisible();
  await expect(page.getByRole("heading", { name: requestTitle })).toBeVisible();
});
test("board filters and private notes", async ({ page }) => {
  await requestFixture(page);
  await page.getByRole("button", { name: "Working", exact: true }).click();
  await expect(
    page.getByRole("button", { name: /^Try a teammate/ }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: /^Needs you/ }).click();
  await page.getByRole("button", { name: /^Try a teammate/ }).click();
  await page
    .getByRole("button", { name: /^(Work details|Review decision)$/ })
    .click();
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
test("work records are available without an assignment limits or checklist editor", async ({
  page,
}) => {
  await open(page);
  await page.getByRole("button", { name: "Details", exact: true }).click();
  await page.getByRole("button", { name: "Request brief" }).click();
  await expect(page.getByRole("button", { name: "Edit brief" })).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Edit checklist" }),
  ).toHaveCount(0);
  expect(await changes(page)).toEqual([]);
});
test("notes and confirmations survive a newer checkpoint without authorizing it", async ({
  page,
}) => {
  await open(page, { ...requestWork, question: "Confirm both scopes?" });
  const draft = page.getByRole("textbox", { name: "Private note" });
  await draft.fill("My draft");
  await page.getByRole("button", { name: "Review options" }).click();
  await page.getByRole("radio", { name: "Allow within limits" }).check();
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
  await page
    .getByRole("button", { name: "Review options", exact: true })
    .click();
  await page.getByRole("radio", { name: "Review draft" }).check();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Return only the proposal?");
  await expect(dialog).toContainText("Proposed change");
  expect(await changes(page)).toEqual([]);
});

test("a long decision option fits and wraps in the review dialog", async ({
  page,
}) => {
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
  await page.getByRole("button", { name: "Review options" }).click();
  const dialog = page.getByRole("dialog");
  const option = dialog.getByRole("radio", { name: choice });
  await expect(option).toBeVisible();
  const label = dialog.getByText(choice, { exact: true });
  const fits = await label.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    const outer = element.closest("fieldset")!.getBoundingClientRect();
    return bounds.width <= outer.width && bounds.height > 24;
  });
  expect(fits).toBe(true);
  await option.check();
  await expect(
    dialog.getByRole("textbox", { name: "Private answer" }),
  ).toHaveValue(choice);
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
  await page.getByRole("button", { name: /^Private request/ }).click();
  await page.getByRole("button", { name: "Review decision" }).click();
  await expect(
    page.getByRole("heading", { name: "Private request" }),
  ).toBeVisible();
  await expect(
    page
      .getByRole("region", { name: "Work progress" })
      .getByRole("button", { name: "Details" }),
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
  await page.getByRole("button", { name: "Review options" }).click();
  await page.getByRole("radio", { name: "Keep on hold" }).check();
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
