import { expect, test, type Page } from "./support/test.js";
import {
  inboxFixture,
  inboxWorkers,
  waitingForAnswer,
  type InboxFixture,
} from "./fixtures/inbox.js";

async function openRequest(
  page: Page,
  workers?: InboxFixture["inboxState"]["workers"],
) {
  await inboxFixture(page, { workers });
  await page.getByRole("button", { name: "Inbox", exact: true }).click();
  await page
    .getByRole("button", { name: /^Review the onboarding copy/ })
    .click();
  await expect(page.locator(".inbox-post")).toBeVisible();
  if (workers?.experimental !== false)
    await page
      .getByRole("button", { name: /^(Work details|Review decision)$/ })
      .click();
  return page.getByRole("region", { name: "Work progress" });
}

async function openAssignment(page: Page) {
  await page
    .getByRole("region", { name: "Work progress" })
    .getByRole("button", { name: "Assign agent" })
    .click();
  return page.getByRole("dialog", { name: "Assign work" });
}

async function openAnswer(page: Page) {
  await page
    .getByRole("region", { name: "Work progress" })
    .getByRole("button", { name: "Answer privately" })
    .click();
  return page.getByRole("dialog", { name: "Private answer" });
}

async function cancelWork(page: Page) {
  await page
    .getByRole("region", { name: "Work progress" })
    .getByRole("button", { name: "Cancel work" })
    .click();
  await page
    .getByRole("dialog", { name: "Cancel work" })
    .getByRole("button", { name: "Confirm cancellation" })
    .click();
}

test("disabled accounts see only ordinary Inbox actions", async ({ page }) => {
  const panel = await openRequest(page, {
    ...waitingForAnswer,
    experimental: false,
  });
  await expect(
    page.getByRole("button", { name: "Assign to me" }),
  ).toBeVisible();
  await expect(panel).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Manage agents" })).toHaveCount(
    0,
  );
});

test("setup opens Cloud connections and selects the only verified agent on return", async ({
  page,
}) => {
  const panel = await openRequest(page, { experimental: true, workers: [] });
  await page
    .getByRole("button", { name: "Agent workload", exact: true })
    .first()
    .click();
  const workload = page.getByRole("complementary", { name: "Agent workload" });
  await workload.getByRole("button", { name: "Connect agent" }).click();
  expect(
    await page.evaluate(
      () => (window as unknown as InboxFixture).inboxState.openedUrl,
    ),
  ).toBe("https://dashboard.example.test/connections");
  await expect(panel).toHaveCount(0);
  await page.evaluate((worker) => {
    (window as unknown as InboxFixture).inboxState.workers!.workers = [worker];
  }, inboxWorkers.workers[0]);
  await page.getByRole("button", { name: "Refresh Inbox" }).click();
  await workload.getByRole("button", { name: "Close panel" }).click();
  await page
    .getByRole("button", { name: /^(Work details|Review decision)$/ })
    .click();
  const dialog = await openAssignment(page);
  await expect(dialog.getByRole("combobox")).toHaveText(
    inboxWorkers.workers[0].name,
  );
  await expect(dialog.getByRole("combobox")).toBeFocused();
});

test("refresh never redirects an open goal to another agent", async ({
  page,
}) => {
  await openRequest(page, {
    ...inboxWorkers,
    workers: [inboxWorkers.workers[0]],
  });
  const dialog = await openAssignment(page);
  const instructions = dialog.getByRole("textbox", { name: "Instructions" });
  await instructions.fill("Review privately");
  const send = dialog.getByRole("button", { name: "Assign", exact: true });
  await expect(send).toBeEnabled();
  await page.evaluate((worker) => {
    (window as unknown as InboxFixture).inboxState.workers!.workers = [worker];
    window.dispatchEvent(new Event("visibilitychange"));
  }, inboxWorkers.workers[1]);
  await expect(dialog.getByRole("combobox")).toHaveText("Choose an agent");
  await expect(send).toBeDisabled();
  await expect(instructions).toHaveValue("Review privately");
  await dialog.getByRole("combobox").click();
  await expect(
    page.getByRole("option", {
      name: inboxWorkers.workers[1].name,
      exact: true,
    }),
  ).toHaveCount(1);
  await page
    .getByRole("option", { name: inboxWorkers.workers[1].name, exact: true })
    .click();
  await expect(send).toBeEnabled();
});

test("target one verified worker and preserve the request ID on retry", async ({
  page,
}) => {
  const panel = await openRequest(page, {
    ...inboxWorkers,
    failure: "request_failed",
    workers: [
      ...inboxWorkers.workers,
      { ...inboxWorkers.workers[0], status: "pending", name: "New worker" },
    ],
  });
  const dialog = await openAssignment(page);
  await expect(dialog.getByRole("combobox")).toBeFocused();
  const send = dialog.getByRole("button", { name: "Assign", exact: true });
  await dialog
    .getByRole("textbox", { name: "Instructions" })
    .fill("Check keyboard navigation");
  await expect(send).toBeDisabled();
  await dialog.getByRole("combobox").click();
  await expect(
    page.getByRole("option", {
      name: inboxWorkers.workers[1].name,
      exact: true,
    }),
  ).toHaveCount(1);
  await page
    .getByRole("option", { name: inboxWorkers.workers[1].name, exact: true })
    .click();
  await send.click();
  await expect(dialog.getByRole("alert")).toContainText("Couldn’t update");
  await page.evaluate(() => {
    delete (window as unknown as InboxFixture).inboxState.workers!.failure;
  });
  await send.click();
  await expect(dialog).toHaveCount(0);
  await expect(panel.getByRole("status")).toHaveText("Queued");
  await expect(panel).toContainText("Checks every 5 minutes");
  const requests = await page.evaluate(() =>
    (window as unknown as InboxFixture).inboxState.calls.filter(
      (item) => item.action === "work",
    ),
  );
  expect(requests).toHaveLength(2);
  expect(requests[1]).toEqual(requests[0]);
  expect(requests[1].input).toMatchObject({
    action: "start",
    workerId: inboxWorkers.workers[1].id,
    expectedRevision: 1,
    requestId: expect.any(String),
    goal: "Check keyboard navigation",
  });
  await cancelWork(page);
  await expect(panel.getByRole("status")).toHaveText("Cancelled");
});

test("a versioned answer resumes work and polls for its result privately", async ({
  page,
}) => {
  const panel = await openRequest(page, waitingForAnswer);
  await expect(panel).toContainText(waitingForAnswer.work.question);
  const dialog = await openAnswer(page);
  await dialog
    .getByRole("textbox", { name: "Private answer" })
    .fill("Yes, add a hint.");
  await dialog.getByRole("button", { name: "Send answer" }).press("Enter");
  await expect(panel.getByRole("status")).toHaveText("Queued");
  const requests = await page.evaluate(() => {
    const { workers, calls } = (window as unknown as InboxFixture).inboxState;
    Object.assign(workers!.work!, {
      status: "finished",
      result: "Reviewed.",
      evidence: "Keyboard hint verified.",
    });
    return calls.filter((entry) =>
      ["work", "reply", "update"].includes(entry.action),
    );
  });
  expect(requests).toHaveLength(1);
  expect(requests[0].input).toMatchObject({
    action: "answer",
    workId: waitingForAnswer.work.id,
    version: 3,
    messageId: "f0000000-0000-4000-8000-000000000001",
    answer: "Yes, add a hint.",
  });
  await expect(panel.getByRole("status")).toHaveText("Completed", {
    timeout: 9000,
  });
  await expect(panel).toContainText("Keyboard hint verified.");
  await page
    .getByRole("button", { name: /^Pick up the export investigation/ })
    .click();
  await expect(panel).toBeHidden();
  await page.getByRole("button", { name: "Work details" }).click();
  await expect(
    panel.getByRole("button", { name: "Assign agent" }),
  ).toBeVisible();
  await expect(panel).not.toContainText("Keyboard hint verified.");
});

test("retry blocked work and hide it when access changes", async ({ page }) => {
  const panel = await openRequest(page, {
    ...waitingForAnswer,
    work: { ...waitingForAnswer.work, status: "blocked", error: "No pickup" },
  });
  await expect(panel.getByRole("alert")).toHaveText("No pickup");
  await panel.getByRole("button", { name: "Retry work" }).click();
  await expect(panel.getByRole("status")).toHaveText("Queued");
  await page.evaluate(() => {
    (window as unknown as InboxFixture).inboxState.workers!.loadFailure =
      "unavailable";
  });
  await page.getByRole("button", { name: "Refresh Inbox" }).click();
  await expect(panel).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Manage agents" })).toHaveCount(
    0,
  );
  await expect(page.locator(".inbox-post")).toBeVisible();
  await page.evaluate(() => {
    (window as unknown as InboxFixture).inboxState.workers!.loadFailure =
      "request_failed";
  });
  await page.getByRole("button", { name: "Refresh Inbox" }).click();
  await expect(
    page.getByRole("button", { name: "Refresh Inbox" }),
  ).toBeEnabled();
  await expect(panel).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Manage agents" })).toHaveCount(
    0,
  );
});

test("a denied answer clears private content before an offline refresh", async ({
  page,
}) => {
  const panel = await openRequest(page, waitingForAnswer);
  const dialog = await openAnswer(page);
  await dialog
    .getByRole("textbox", { name: "Private answer" })
    .fill("Private response");
  await page.evaluate(() => {
    const state = (window as unknown as InboxFixture).inboxState.workers!;
    state.failure = "unavailable";
    state.loadFailure = "request_failed";
  });
  await dialog.getByRole("button", { name: "Send answer" }).click();
  await expect(
    page.getByText("Couldn’t save. Check your Inbox access."),
  ).toBeVisible();
  await expect(panel).toHaveCount(0);
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Manage agents" })).toHaveCount(
    0,
  );
  await expect(page.locator(".inbox-post")).toBeVisible();
});

test("a brief refresh failure preserves the private draft", async ({
  page,
}) => {
  await openRequest(page, waitingForAnswer);
  const dialog = await openAnswer(page);
  const answer = dialog.getByRole("textbox", { name: "Private answer" });
  await answer.fill("Yes, include a keyboard hint.");
  await page.evaluate(() => {
    (window as unknown as InboxFixture).inboxState.workers!.loadFailure =
      "request_failed";
    window.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(dialog.getByRole("alert")).toContainText("Couldn’t refresh");
  await expect(answer).toBeDisabled();
  await page.evaluate(() => {
    delete (window as unknown as InboxFixture).inboxState.workers!.loadFailure;
  });
  await dialog.getByRole("button", { name: "Try again" }).click();
  await expect(answer).toBeEnabled();
  await expect(answer).toHaveValue("Yes, include a keyboard hint.");
});

test("long private questions wrap in a compact window with light system appearance", async ({
  page,
}) => {
  await page.setViewportSize({ width: 840, height: 610 });
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  const panel = await openRequest(page, {
    ...waitingForAnswer,
    workers: [],
    work: {
      ...waitingForAnswer.work,
      question: "A".repeat(1000),
      workerName: "W".repeat(80),
    },
  });
  await expect(
    panel.getByRole("button", { name: "Answer privately" }),
  ).toBeDisabled();
  expect(
    await panel.evaluate(
      (element) => element.scrollWidth <= element.clientWidth,
    ),
  ).toBe(true);
  await cancelWork(page);
  await expect(panel.getByRole("status")).toHaveText("Cancelled");
});
