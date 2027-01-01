import { expect, test, type Page } from "./support/test.js";
import {
  firstTeam,
  inboxAgents,
  inboxFixture,
  type InboxFixture,
} from "./fixtures/inbox.js";
import {
  requestTitle,
  requestWork,
  requestWorkers,
} from "./fixtures/inbox-request.js";

const coordinator = {
  id: "planner",
  name: "Planner",
  projectId: firstTeam,
  role: "coordinator",
  mode: "scheduled",
  status: "verified",
};
const executor = {
  id: "author",
  name: "Workspace",
  projectId: firstTeam,
  provider: "codex",
  online: true,
  operations: ["investigate", "implement", "test"],
  status: "verified",
};
const reviewer = {
  ...executor,
  id: "peer",
  name: "Reviewer",
  provider: "claude",
  operations: ["review"],
};
const directory = {
  ...requestWorkers,
  requests: [],
  work: undefined,
  orchestrationVersion: 1,
  coordinators: [coordinator],
  executors: [executor, reviewer],
};
const firstRequest = {
  title: requestTitle,
  projectName: "Studio",
  body: "Test delayed saves.",
};

async function calls(page: Page, action: string) {
  return page.evaluate(
    (action) =>
      (window as unknown as InboxFixture).inboxState.calls
        .filter((entry) => entry.action === action)
        .map((entry) => entry.input),
    action,
  );
}
async function open(page: Page, showDetails = true) {
  await page.getByRole("button", { name: "Inbox", exact: true }).click();
  await page.getByRole("button", { name: /^Try a teammate/ }).click();
  await expect(page.getByRole("heading", { name: requestTitle })).toBeVisible();
  if (showDetails)
    await page
      .getByRole("button", { name: /^(Work details|Review decision)$/ })
      .click();
}

test("legacy pickup keeps its default worker and payload beside a coordinator", async ({
  page,
}) => {
  await inboxFixture(page, {
    workers: directory,
    firstRequest,
    assignableAgents: inboxAgents,
  });
  await open(page);
  await page.getByRole("button", { name: "Assign agent", exact: true }).click();
  await page.getByRole("combobox", { name: "Agent", exact: true }).click();
  await page
    .getByRole("option", { name: requestWork.workerName, exact: true })
    .click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Assign", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const [request] = await calls(page, "work");
  expect(request.workerId).toBe(requestWork.workerId);
  expect(request).not.toHaveProperty("routing");
  expect(request).not.toHaveProperty("executorIds");
});

test("an open message offers an enabled coordinator directly in the assignment selector", async ({
  page,
}) => {
  const planner = {
    ...inboxAgents[0],
    name: coordinator.name,
    coordinator: true,
  };
  await inboxFixture(page, {
    workers: directory,
    firstRequest,
    assignableAgents: [planner, inboxAgents[1]],
    threadReplies: 1,
  });
  await open(page, false);
  const picker = page.getByRole("button", { name: "Assign", exact: true });
  await expect(picker).toBeVisible();
  await picker.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("Instructions")).toBeVisible();
  await dialog.getByRole("combobox", { name: "Agent" }).click();
  await page.getByRole("option", { name: planner.name, exact: true }).click();
  await dialog.getByRole("button", { name: "Assign", exact: true }).click();
  await expect.poll(async () => (await calls(page, "update")).length).toBe(1);
  expect(await calls(page, "update")).toMatchObject([
    { action: "assign", agentConnectionId: planner.id },
  ]);
  expect(await calls(page, "work")).toEqual([]);
});

test("the combined picker still assigns an open thread to me", async ({
  page,
}) => {
  await inboxFixture(page, {
    workers: directory,
    firstRequest,
    assignableAgents: [{ ...inboxAgents[0], coordinator: true }],
    threadReplies: 1,
  });
  await open(page, false);
  await page.getByRole("button", { name: "Assign to me" }).click();
  await expect
    .poll(() => calls(page, "update"))
    .toMatchObject([{ action: "claim" }]);
  expect(await calls(page, "work")).toEqual([]);
});

for (const action of ["release", "complete"]) {
  test(
    "the assignee can " + action + " the original thread",
    async ({ page }) => {
      await threadFixture(page, "clarifying");
      await page.getByRole("button", { name: "All", exact: true }).click();
      await page.getByRole("button", { name: /^Try a teammate/ }).click();
      if (action === "release") {
        await page.getByRole("button", { name: "Assigned to Planner" }).click();
        await page.getByRole("menuitem", { name: "Unassign" }).click();
      } else await page.getByRole("button", { name: "Mark done" }).click();
      await expect
        .poll(() => calls(page, "update"))
        .toMatchObject([{ action }]);
      expect(await calls(page, "work")).toEqual([]);
    },
  );
}

test("a coordinator needs an approved independent reviewer in this project", async ({
  page,
}) => {
  await inboxFixture(page, {
    workers: {
      ...directory,
      workers: [],
      executors: [
        executor,
        reviewer,
        {
          ...reviewer,
          id: "remote",
          name: "Other project",
          projectId: "other",
        },
        { ...reviewer, id: "old", name: "Revoked", status: "paused" },
      ],
    },
    firstRequest,
  });
  await open(page);
  await page.getByRole("button", { name: "Assign agent", exact: true }).click();
  const dialog = page.getByRole("dialog");
  const picker = dialog.getByRole("combobox", { name: "Agent" });
  await picker.click();
  await expect(
    page.getByRole("option", { name: /Other project|Revoked/ }),
  ).toHaveCount(0);
  await page
    .getByRole("option", { name: coordinator.name, exact: true })
    .click();
  const send = dialog.getByRole("button", { name: "Assign", exact: true });
  await send.click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await calls(page, "work")).toEqual([
    expect.objectContaining({
      action: "start",
      workerId: "planner",
      executorIds: ["author", "peer"],
      routing: "coordinated",
      orchestrationVersion: 1,
    }),
  ]);
  await expect(
    page
      .getByRole("region", { name: "Agents", exact: true })
      .getByText("Planner"),
  ).toBeVisible();
  await page
    .getByRole("region", { name: "Agents", exact: true })
    .getByRole("button", { name: "View all" })
    .click();
  await expect(page.getByText("Planner · Coordinator")).toBeVisible();
});

test("one offline local agent can queue general work", async ({ page }) => {
  await inboxFixture(page, {
    workers: {
      ...directory,
      workers: [],
      coordinators: [],
      executors: [{ ...executor, online: false, generalWork: true }],
      agentVersion: 1,
      generalWorkVersion: 1,
    },
    firstRequest,
  });
  await open(page);
  await page.getByRole("button", { name: "Assign agent", exact: true }).click();
  const dialog = page.getByRole("dialog");
  const picker = dialog.getByRole("combobox", { name: "Agent" });
  await picker.click();
  await expect(page.getByRole("option")).toHaveCount(1);
  await page.getByRole("option", { name: executor.name, exact: true }).click();
  await dialog
    .getByLabel("Instructions")
    .fill("Review, implement, and test the change.");
  const send = dialog.getByRole("button", { name: "Assign", exact: true });
  await send.click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await calls(page, "work")).toEqual([
    expect.objectContaining({
      workerId: "author",
      executorIds: ["author"],
      routing: "local",
      operation: "task",
      orchestrationVersion: 1,
    }),
  ]);
});

for (const routing of ["local", "coordinated"] as const) {
  test(
    "version two work uses only an agent and instructions: " + routing,
    async ({ page }) => {
      const selection = routing === "local" ? executor : coordinator;
      await inboxFixture(page, {
        workers: {
          ...directory,
          workers: [],
          coordinators: [coordinator],
          executors: [
            { ...executor, generalWork: true, generalWorkVersion: 2 },
          ],
          agentVersion: 1,
          generalWorkVersion: 2,
        },
        firstRequest,
      });
      await open(page);
      await page
        .getByRole("button", { name: "Assign agent", exact: true })
        .click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("combobox", { name: "Agent" }).click();
      await expect(page.getByRole("option")).toHaveCount(2);
      await page
        .getByRole("option", { name: selection.name, exact: true })
        .click();
      await dialog
        .getByLabel("Instructions")
        .fill("Review, change, and test this.");
      await dialog.getByRole("button", { name: "Assign", exact: true }).click();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      const work = await calls(page, "work");
      expect(work).toEqual([
        expect.objectContaining({
          routing,
          workerId: selection.id,
          goal: "Review, change, and test this.",
          orchestrationVersion: 1,
          generalWorkVersion: 2,
        }),
      ]);
      expect(work[0]).not.toHaveProperty("operation");
      expect(work[0]).not.toHaveProperty("executorIds");
      expect(work[0]).not.toHaveProperty("ownerReview");
      expect(work[0]).not.toHaveProperty("checklist");
    },
  );
}

test("older services never trigger device setup or offer coordinator routing", async ({
  page,
}) => {
  await inboxFixture(page, {
    workers: { ...directory, orchestrationVersion: undefined },
    firstRequest,
  });
  await page.getByRole("button", { name: "Inbox", exact: true }).click();
  await expect(page.getByRole("button", { name: /Local agents/ })).toHaveCount(
    0,
  );
  await page.getByRole("button", { name: /^Try a teammate/ }).click();
  await page
    .getByRole("button", { name: /^(Work details|Review decision)$/ })
    .click();
  await page.getByRole("button", { name: "Assign agent", exact: true }).click();
  await expect(
    page.getByRole("option", { name: /Planner|Workspace|Reviewer/ }),
  ).toHaveCount(0);
  expect(await calls(page, "localExecutors")).toEqual([]);
});

test("file changes require explicit opt-in for the folder and confirmation to disable", async ({
  page,
}) => {
  await inboxFixture(page, {
    workers: { ...directory, executors: [] },
    firstRequest,
  });
  await page.setViewportSize({ width: 810, height: 660 });
  await page.getByRole("button", { name: "Inbox", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "New message" }),
  ).toBeInViewport({ ratio: 1 });
  await page
    .getByRole("button", { name: "Agent workload", exact: true })
    .first()
    .click();
  const manageAgents = page.getByRole("button", { name: "Manage agents" });
  await manageAgents.scrollIntoViewIfNeeded();
  await expect(manageAgents).toBeInViewport({ ratio: 1 });
  await page.getByRole("button", { name: "Local agents" }).click();
  await page.getByRole("button", { name: "Enable a local agent" }).click();
  await page.getByLabel("Project folder").selectOption({ index: 1 });
  await page.getByLabel("Installed agent").selectOption("codex");
  await page.getByLabel("Agent name").fill("Workspace");
  await expect(
    page.getByRole("button", { name: "Enable agent" }),
  ).toBeDisabled();
  await page.getByRole("switch", { name: "Implementation" }).check();
  expect(await calls(page, "enableExecutor")).toEqual([]);
  await page.getByRole("button", { name: "Enable with file edits" }).click();
  await page.getByRole("button", { name: "Disable Workspace" }).click();
  await expect(page.getByText(/cancels unfinished assignments/)).toBeVisible();
  await page.getByRole("button", { name: "Keep enabled" }).click();
  expect(await calls(page, "disableExecutor")).toEqual([]);
  await page.getByRole("button", { name: "Disable Workspace" }).click();
  await page.getByRole("button", { name: "Disable and cancel work" }).click();
  await expect(page.getByText(/Workspace · Codex · Disabled/)).toBeVisible();
  expect(await calls(page, "enableExecutor")).toEqual([
    expect.objectContaining({
      name: "Workspace",
      confirmed: true,
      provider: "codex",
      operations: ["implement"],
      projectId: firstTeam,
    }),
  ]);
  expect(await calls(page, "disableExecutor")).toEqual([
    { executorId: "enabled" },
  ]);
});

test("version two local grants describe folder capabilities", async ({
  page,
}) => {
  await inboxFixture(page, {
    workers: { ...directory, executors: [], generalWorkVersion: 2 },
    firstRequest,
  });
  await page.getByRole("button", { name: "Inbox", exact: true }).click();
  await page
    .getByRole("button", { name: "Agent workload", exact: true })
    .first()
    .click();
  await page.getByRole("button", { name: "Local agents" }).click();
  await page.getByRole("button", { name: "Enable a local agent" }).click();
  await page.getByLabel("Project folder").selectOption({ index: 1 });
  await page.getByLabel("Installed agent").selectOption("codex");
  await page.getByLabel("Agent name").fill("Workspace");
  await page.getByRole("switch", { name: "Edit project files" }).check();
  await expect(
    page.getByRole("switch", { name: "Run project checks" }),
  ).not.toBeChecked();
  await page.getByRole("button", { name: "Enable with file edits" }).click();
  expect(await calls(page, "enableExecutor")).toEqual([
    expect.objectContaining({
      operations: ["implement", "correct"],
      confirmed: true,
    }),
  ]);
});

async function threadFixture(
  page: Page,
  state:
    | "selecting"
    | "clarifying"
    | "asking"
    | "decision"
    | "writing"
    | "freeDecision"
    | "queued",
  claimedByYou = true,
  queueReason?: string,
) {
  const decision = state === "decision" || state === "freeDecision";
  const steps = state === "selecting" ? requestWork.brief.steps : [];
  const work = {
    ...requestWork,
    workerName: coordinator.name,
    workerId: coordinator.id,
    routing: "coordinated",
    status: decision || state === "asking" ? "waiting" : "queued",
    brief: {
      inboxThread: true,
      steps,
      total: steps.length,
      completed: 0,
      prompt: decision
        ? {
            ...requestWork.brief.prompt,
            recommended: state === "decision" ? "Keep on hold" : undefined,
            options:
              state === "freeDecision" ? [] : requestWork.brief.prompt.options,
          }
        : undefined,
    },
    executorIds: state === "selecting" ? [] : [executor.id],
    assignments:
      state === "selecting"
        ? []
        : [
            {
              id: "read",
              executorId: executor.id,
              name: state === "writing" ? "Scribe" : executor.name,
              provider: state === "writing" ? "mcp" : "codex",
              operation: "task",
              status:
                state === "writing"
                  ? "running"
                  : state === "queued"
                    ? "queued"
                    : "waiting",
              queueReason,
              stepIds: [],
            },
          ],
  };
  await inboxFixture(page, {
    firstRequest: {
      ...firstRequest,
      status: "claimed",
      claimedByYou,
      assignedAgentName: coordinator.name,
    },
    workers: {
      ...directory,
      requests: [work],
      work,
      coordinators: decision ? [] : directory.coordinators,
      executors: [],
    },
    threadReplies: state === "queued" ? 0 : 2,
  });
  if (state !== "queued")
    await page.evaluate(
      ({ worker, planner }) => {
        const { replies } = (window as unknown as InboxFixture).inboxState;
        Object.assign(replies[1], {
          sourceAgentName: worker,
          sourceAgent: "codex",
          body: "Which format would you like?",
        });
        Object.assign(replies[0], {
          sourceAgentName: planner,
          sourceAgent: "grok",
          body: "Include the two versions.",
        });
      },
      { worker: executor.name, planner: coordinator.name },
    );
  await page.getByRole("button", { name: "Inbox", exact: true }).click();
}

test("Inbox opens the thread while the coordinator answers a worker", async ({
  page,
}) => {
  await threadFixture(page, "clarifying");
  await page.getByRole("button", { name: "All", exact: true }).click();
  await page.getByRole("button", { name: /^Try a teammate/ }).click();
  await expect(page.getByRole("heading", { name: requestTitle })).toBeVisible();
  await expect(page.getByRole("button", { name: "Mark done" })).toBeVisible();
  const assignee = page.getByRole("button", { name: "Assigned to Planner" });
  await assignee.click();
  await expect(page.getByRole("menuitem", { name: "Unassign" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(assignee).toBeFocused();
  const replies = page.getByRole("list", { name: "Replies" });
  await expect(replies.locator("strong")).toHaveText([
    executor.name,
    coordinator.name,
  ]);
  await expect(replies).toContainText("Which format would you like?");
  await expect(replies).toContainText("Include the two versions.");
  await expect(
    page.getByRole("textbox", { name: "Write a reply" }),
  ).toBeVisible();
  await expect(page.getByText("0 of 0")).toHaveCount(0);
  await page
    .getByRole("button", { name: /^(Work details|Review decision)$/ })
    .click();
  await expect(
    page.getByRole("region", { name: "Work progress" }).getByRole("status"),
  ).toHaveText("Waiting for coordinator");
  await expect(
    page.getByRole("progressbar", { name: "Completed checkpoints" }),
  ).toHaveCount(0);
  await expect(
    page.getByText(/waiting for your decision|waiting for you/i),
  ).toHaveCount(0);
  await page
    .getByRole("region", { name: "Agents", exact: true })
    .getByRole("button", { name: "View all" })
    .click();
  await expect(page.getByRole("dialog")).toContainText(
    "Waiting for coordinator",
  );
});

for (const [label, reason] of [
  ["before", undefined],
  ["after", "Waiting for Workspace to finish its current task."],
] as const) {
  test(`queued assignment displays one status line (${label})`, async ({
    page,
  }) => {
    await threadFixture(page, "queued", true, reason);
    await page.getByRole("button", { name: /^Try a teammate/ }).click();
    await page
      .getByRole("button", { name: /^(Work details|Review decision)$/ })
      .click();
    const status = reason ?? "Waiting for Workspace to pick up the assignment.";
    await expect(page.getByText(status, { exact: true })).toBeVisible();
    if (process.env.ORKA_QUEUE_CAPTURE) {
      await page.screenshot({
        path: `${process.env.ORKA_QUEUE_CAPTURE}/mac-queue-${label}.png`,
      });
    }
  });
}

test("a running MCP task needs no category, sequence or extra reviewer", async ({
  page,
}) => {
  await threadFixture(page, "writing");
  await page.getByRole("button", { name: /^Try a teammate/ }).click();
  await page
    .getByRole("button", { name: /^(Work details|Review decision)$/ })
    .click();
  const request = page.getByRole("region", { name: "Work progress" });
  await expect(request.getByText("Scribe", { exact: true })).toBeVisible();
  await expect(request.getByRole("status")).toHaveText("In progress");
  await page
    .getByRole("region", { name: "Agents", exact: true })
    .getByRole("button", { name: "View all" })
    .click();
  const details = page.getByRole("dialog");
  await expect(details).toContainText("Scribe · Task · Working");
  await expect(details).toContainText("MCP");
});

test("request details remain available before a worker is chosen", async ({
  page,
}) => {
  await threadFixture(page, "selecting");
  await page.getByRole("button", { name: /^Try a teammate/ }).click();
  await page
    .getByRole("button", { name: /^(Work details|Review decision)$/ })
    .click();
  await expect(page.getByRole("region", { name: "Checkpoints" })).toBeVisible();
  await expect(
    page
      .getByRole("region", { name: "Checkpoints" })
      .getByText(requestWork.brief.steps[0].label),
  ).toBeVisible();
  await page
    .getByRole("region", { name: "Agents", exact: true })
    .getByRole("button", { name: "View all" })
    .click();
  const details = page.getByRole("dialog");
  await expect(details).toContainText("Planner · Coordinator");
  await expect(details).toContainText("Waiting for an assignment.");
});

test("a coordinator question opens the original thread from the board", async ({
  page,
}) => {
  await threadFixture(page, "asking");
  await page.getByRole("button", { name: /^Try a teammate/ }).click();
  await page.getByRole("textbox", { name: "Write a reply" }).fill("Use both.");
  await page.getByRole("button", { name: "Send reply" }).click();
  await expect(page.getByText("Use both.")).toBeVisible();
  expect(await calls(page, "reply")).toMatchObject([
    { messageId: requestWork.messageId, body: "Use both." },
  ]);
  expect(await calls(page, "work")).toEqual([]);
});

test("an incoming private decision preserves the unsent thread reply", async ({
  page,
}) => {
  await threadFixture(page, "writing");
  await page.getByRole("button", { name: "All", exact: true }).click();
  await page.getByRole("button", { name: /^Try a teammate/ }).click();
  const reply = page.getByRole("textbox", { name: "Write a reply" });
  await reply.fill("Draft for the project");
  const refresh = async (decision: boolean) => {
    await page.evaluate(
      ({ decision, prompt }) => {
        const work = (window as unknown as InboxFixture).inboxState.workers!
          .work!;
        Object.assign(work, {
          version: Number(work.version) + 1,
          status: decision ? "waiting" : "queued",
          brief: { inboxThread: true, prompt: decision ? prompt : undefined },
        });
      },
      { decision, prompt: requestWork.brief.prompt },
    );
    await page
      .getByRole("button", { name: "Refresh Inbox", exact: true })
      .last()
      .click();
  };
  await refresh(true);
  await page
    .getByRole("button", { name: /^(Work details|Review decision)$/ })
    .click();
  await expect(
    page.getByRole("button", { name: "Review options" }),
  ).toBeVisible();
  await expect(reply).toHaveValue("Draft for the project");
  await refresh(false);
  await expect(reply).toHaveValue("Draft for the project");
  expect(await calls(page, "reply")).toEqual([]);
  expect(await calls(page, "work")).toEqual([]);
});

test("explicit owner decisions stay private on Inbox threads", async ({
  page,
}) => {
  await threadFixture(page, "decision");
  await page.getByRole("button", { name: "All", exact: true }).click();
  await page.getByRole("button", { name: /^Try a teammate/ }).click();
  await page
    .getByRole("button", { name: /^(Work details|Review decision)$/ })
    .click();
  await page.getByRole("button", { name: "Details", exact: true }).click();
  await page.getByRole("button", { name: "Request brief" }).click();
  await expect(
    page.getByRole("dialog").getByRole("button", { name: "Cancel work" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Edit brief" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Progress", exact: true }).click();
  await page.getByRole("button", { name: "Review options" }).click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByText("Keep on hold", { exact: true }).first(),
  ).toBeVisible();
  const allow = dialog.getByRole("radio", { name: "Allow within limits" });
  await expect(allow).toBeEnabled();
  await allow.check();
  await page.getByRole("button", { name: "Send answer" }).click();
  await expect.poll(async () => (await calls(page, "work")).length).toBe(1);
  expect(await calls(page, "reply")).toEqual([]);
});

test("the owner can answer privately when the MCP orchestrator is absent from the picker", async ({
  page,
}) => {
  await threadFixture(page, "freeDecision");
  await page.getByRole("button", { name: /^Try a teammate/ }).click();
  await page
    .getByRole("button", { name: /^(Work details|Review decision)$/ })
    .click();
  const answer = page.getByRole("button", { name: "Answer privately" });
  await expect(answer).toBeEnabled();
  await expect(
    page.getByText(/Open Manage agents to verify access/),
  ).toHaveCount(0);
  await answer.click();
  await page
    .getByRole("textbox", { name: "Private answer" })
    .fill("Keep the existing access.");
  await page.getByRole("button", { name: "Send answer" }).click();
  await expect
    .poll(() => calls(page, "work"))
    .toMatchObject([
      {
        action: "answer",
        workId: requestWork.id,
        version: requestWork.version,
        messageId: requestWork.messageId,
        answer: "Keep the existing access.",
      },
    ]);
  expect(await calls(page, "reply")).toEqual([]);
});

test("another person's claim does not allow a private answer", async ({
  page,
}) => {
  await threadFixture(page, "freeDecision", false);
  await page.getByRole("button", { name: /^Try a teammate/ }).click();
  await page
    .getByRole("button", { name: /^(Work details|Review decision)$/ })
    .click();
  await expect(
    page.getByRole("button", { name: "Answer privately" }),
  ).toBeDisabled();
  expect(await calls(page, "work")).toEqual([]);
});

test("assignment-specific local approval and read-only session never answer the request", async ({
  page,
}) => {
  await page.setViewportSize({ width: 810, height: 640 });
  const ref = {
    assignmentId: "write",
    sessionId: "private-session",
    executorId: "author",
  };
  await inboxFixture(page, {
    firstRequest,
    workers: {
      ...directory,
      work: {
        ...requestWork,
        workerName: coordinator.name,
        workerId: coordinator.id,
        status: "running",
        routing: "coordinated",
        executorIds: ["author", "peer"],
        assignments: [
          {
            ...executor,
            ...ref,
            id: "write",
            stepIds: ["step-0"],
            operation: "implement",
            status: "running",
          },
        ],
      },
    },
    device: {
      providers: ["codex"],
      executors: [
        {
          ...executor,
          ...ref,
          state: "approval",
          folder: "/Projects/studio",
          approval: { id: "edit", description: "Edit the selected file?" },
        },
      ],
    },
  });
  await open(page);
  await page.getByRole("button", { name: "Review permission" }).click();
  await expect(page.getByText("Workspace needs your approval")).toBeVisible();
  await page.getByRole("button", { name: "Allow once" }).click();
  await expect(page.getByText("Workspace needs your approval")).toHaveCount(0);
  await page.keyboard.press("Escape");
  expect(await calls(page, "executorApproval")).toEqual([
    { executorId: "author", approvalId: "edit", allow: true },
  ]);
  await page
    .getByRole("region", { name: "Agents", exact: true })
    .getByRole("button", { name: "View session" })
    .click();
  await page.getByRole("button", { name: "Open session" }).click();
  await expect(
    page.getByRole("dialog", { name: "Workspace · session" }),
  ).toContainText("Observed a delayed save.");
  expect(await calls(page, "executorSession")).toEqual([
    { projectId: firstTeam, ...ref },
  ]);
  expect(await calls(page, "work")).toEqual([]);
  expect(await calls(page, "reply")).toEqual([]);
});

test("local work keeps decisions and notes but does not offer unsupported brief changes", async ({
  page,
}) => {
  await inboxFixture(page, {
    firstRequest,
    workers: {
      ...directory,
      work: {
        ...requestWork,
        workerName: executor.name,
        workerId: executor.id,
        routing: "local",
        executorIds: [executor.id],
        assignments: [
          {
            ...executor,
            id: "write",
            executorId: executor.id,
            stepIds: ["step-0"],
            operation: "implement",
            status: "waiting",
          },
        ],
      },
    },
  });
  await open(page);
  await page.getByRole("button", { name: "Agent view" }).click();
  await expect(page.getByText(/Read only · Scoped to/)).toHaveCount(0);
  await page.getByRole("button", { name: "Progress", exact: true }).click();
  await page.getByRole("button", { name: "Details", exact: true }).click();
  await page.getByRole("button", { name: "Request brief" }).click();
  await expect(
    page.getByRole("dialog").getByRole("button", { name: "Cancel work" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Edit brief" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Decisions", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Replace decision" }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Progress", exact: true }).click();
  await page.getByRole("button", { name: "Review options" }).click();
  await page.getByRole("radio", { name: "Allow within limits" }).check();
  await expect(
    page.getByText("The agent has read-only access.", { exact: false }),
  ).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Send answer" })).toBeEnabled();
});

test("retired cloud runners never appear as local workers", async ({
  page,
}) => {
  await inboxFixture(page, {
    workers: {
      ...directory,
      agentVersion: 1,
      workers: [],
      coordinators: [],
      executors: [
        {
          ...executor,
          kind: "cloud",
          environmentId: "remote",
          agentId: "engineer",
          operations: ["investigate"],
        },
      ],
    },
    firstRequest,
  });
  await open(page);
  const start = page.getByRole("button", { name: "Assign agent", exact: true });
  if ((await start.isVisible()) && (await start.isEnabled()))
    await start.click();
  await expect(page.locator('option[value^="local/author/"]')).toHaveCount(0);
  expect(await calls(page, "work")).toHaveLength(0);
});
for (const choice of ["implement", "owner"]) {
  const operation = choice === "owner" ? "implement" : choice;
  test(
    "Registry coordination scopes " + choice + " to the selected worker",
    async ({ page }) => {
      await inboxFixture(page, {
        workers: {
          ...directory,
          agentVersion: 1,
          workers: [],
          ownerReviewVersion: choice === "owner" ? 1 : undefined,
          coordinators: [{ ...coordinator, destinations: ["local"] }],
          executors: [
            { ...executor, operations: [...executor.operations, "correct"] },
            ...(choice === "owner" ? [] : [reviewer]),
            { ...reviewer, id: "cloud", kind: "cloud", name: "Cloud reviewer" },
          ],
        },
        firstRequest,
      });
      await open(page);
      await page
        .getByRole("button", { name: "Assign agent", exact: true })
        .click();
      const dialog = page.getByRole("dialog");
      await expect(
        dialog.getByRole("option", { name: /Cloud reviewer/ }),
      ).toHaveCount(0);
      await dialog.getByRole("combobox", { name: "Agent" }).click();
      await expect(
        page.getByRole("option", { name: coordinator.name, exact: true }),
      ).toHaveCount(1);
      await page
        .getByRole("option", { name: coordinator.name, exact: true })
        .click();
      const send = dialog.getByRole("button", { name: "Assign", exact: true });
      await send.click();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      expect((await calls(page, "work"))[0]).toMatchObject({
        operation,
        executorIds: choice === "implement" ? ["author", "peer"] : ["author"],
        ...(choice === "owner" && { ownerReview: true }),
        agentVersion: 1,
        routing: "coordinated",
      });
    },
  );
}

for (const verdict of ["approved", "changes"]) {
  test("Review a tested snapshot in Inbox: " + verdict, async ({ page }) => {
    const review = {
      id: "review-1",
      revision: "abc",
      snapshot: "b".repeat(64),
      writeId: "write",
      testId: "test",
      summary: "Sort folders consistently.",
    };
    await inboxFixture(page, {
      firstRequest,
      workers: {
        ...directory,
        agentVersion: 1,
        ownerReviewVersion: 1,
        work: {
          ...requestWork,
          workerName: coordinator.name,
          workerId: coordinator.id,
          status: "waiting",
          routing: "coordinated",
          executorIds: ["author"],
          assignments: [
            {
              id: "write",
              executorId: executor.id,
              name: executor.name,
              provider: executor.provider,
              stepIds: [],
              version: 1,
              operation: "implement",
              status: "finished",
              evidence: "Updated folder ordering.",
            },
            {
              id: "test",
              executorId: executor.id,
              name: executor.name,
              provider: executor.provider,
              stepIds: [],
              version: 1,
              operation: "test",
              status: "finished",
              evidence: "Folder tests passed.",
            },
          ],
          brief: { ...requestWork.brief, ownerReview: review },
        },
      },
    });
    await open(page);
    await page.getByRole("button", { name: "Review result" }).click();
    await expect(
      page.getByRole("region", { name: "Your review" }),
    ).toContainText(review.snapshot);
    await expect(
      page.getByRole("button", { name: "Allow within limits" }),
    ).toHaveCount(0);
    const approve = page.getByRole("button", { name: "Approve changes" });
    const change = page
      .getByRole("dialog")
      .getByRole("button", { name: "Request changes" });
    await expect(approve).toBeDisabled();
    await expect(change).toBeDisabled();
    if (verdict === "approved") {
      await page.getByLabel(/I reviewed these changes/).check();
      await approve.click();
    } else {
      await page.getByLabel("Review feedback").fill("Preserve case.");
      await change.click();
    }
    await expect
      .poll(async () => (await calls(page, "work")).length)
      .toEqual(1);
    expect((await calls(page, "work"))[0]).toMatchObject({
      action: "reviewWork",
      reviewId: review.id,
      verdict,
      agentVersion: 1,
      workId: requestWork.id,
      version: requestWork.version,
      detail: verdict === "changes" ? "Preserve case." : "",
    });
  });
}

for (const missing of [false, true]) {
  test(
    "retired private review " +
      (missing
        ? "cannot approve missing evidence"
        : "shows only the linked evidence"),
    async ({ page }) => {
      const work = {
        ...requestWork,
        title: "Private request",
        goal: "",
        question: "Approve this tested workspace or request changes?",
        summary: undefined,
        workerName: coordinator.name,
        workerId: coordinator.id,
        decisionOnly: true,
        status: "waiting",
        routing: "coordinated",
        brief: {
          ownerReview: {
            id: "review-1",
            revision: "abc",
            snapshot: "b".repeat(64),
            writeId: "write",
            testId: "test",
            summary: "Sort folders consistently.",
          },
          nextOwner: "You",
          steps: [{ id: "step", label: "Alphabetical sort" }],
        },
        assignments: [
          {
            id: "write",
            name: executor.name,
            operation: "implement",
            status: "finished",
            evidence: "Updated folder ordering.",
          },
          ...(missing
            ? []
            : [
                {
                  id: "test",
                  name: executor.name,
                  operation: "test",
                  status: "finished",
                  evidence: "Folder tests passed.",
                  stepEvidence: [{ id: "step", evidence: "Order matches." }],
                },
              ]),
        ],
      };
      const workers = {
        ...directory,
        agentVersion: 1,
        ownerReviewVersion: 1,
        work,
        requests: [work],
        decisionContext: {
          id: work.messageId,
          projectId: firstTeam,
          status: "open",
          revision: 1,
          claimedByYou: false,
        },
      };
      await inboxFixture(page, { firstRequest, workers });
      await page.getByRole("button", { name: "Inbox", exact: true }).click();
      await page.getByRole("button", { name: /^Private request/ }).click();
      await page.getByRole("button", { name: "Review decision" }).click();
      await page.getByRole("button", { name: "Review result" }).click();
      const region = page.getByRole("region", { name: "Your review" });
      await expect(region).toContainText("Updated folder ordering.");
      await expect(page.getByText(requestTitle)).toHaveCount(0);
      const check = page.getByLabel(/I reviewed these changes/);
      const approve = page.getByRole("button", { name: "Approve changes" });
      await expect(approve).toBeDisabled();
      if (missing) {
        await expect(check).toBeDisabled();
        await expect(region.getByRole("alert")).toContainText(
          "test results are missing",
        );
        return;
      }
      await expect(region).toContainText("Folder tests passed.");
      await expect(region).toContainText("Alphabetical sort · Order matches.");
      await check.check();
      await approve.click();
      await expect
        .poll(() => calls(page, "work"))
        .toEqual([
          expect.objectContaining({
            action: "reviewWork",
            reviewId: "review-1",
            verdict: "approved",
          }),
        ]);
    },
  );
}

const interruption =
  "The session stopped reporting. Check its last action before retrying.";
async function interruptedRequest(
  page: Page,
  mode: "unsafe" | "retry" | "resume",
  failure?: "recovery_unavailable" | "conflict",
  reason = interruption,
) {
  const canResume = mode === "resume";
  const agent = canResume ? coordinator : executor;
  const work = {
    ...requestWork,
    routing: canResume ? "coordinated" : "local",
    workerId: agent.id,
    workerName: agent.name,
    status: "blocked",
    brief: { nextOwner: "You", inboxThread: canResume },
    question: undefined,
    error: reason,
    summary: reason,
    assignments: [
      {
        ...executor,
        id: "write",
        executorId: executor.id,
        status: reason === interruption ? "blocked" : "failed",
        summary: reason,
        sessionId: "same-session",
        operation: "implement",
        stepIds: [],
        version: 2,
        retryBlocked: mode !== "retry",
        canResume,
      },
    ],
  };
  await inboxFixture(page, {
    firstRequest: canResume
      ? {
          ...firstRequest,
          status: "claimed",
          claimedByYou: true,
          assignedAgentName: coordinator.name,
        }
      : firstRequest,
    workers: { ...directory, agentVersion: 1, work, requests: [work], failure },
  });
  await page.getByRole("button", { name: "Inbox", exact: true }).click();
  await page.getByRole("button", { name: /^Try a teammate/ }).click();
  await page
    .getByRole("button", { name: /^(Work details|Review decision)$/ })
    .click();
  await expect(page.getByRole("alert")).toBeVisible();
}

test("an unsafe retry shows one interruption and no relaunch", async ({
  page,
}) => {
  await interruptedRequest(page, "unsafe");
  await expect(page.getByText(interruption)).toHaveCount(0);
  await expect(page.getByRole("alert")).toHaveText(
    "Delivery was interrupted. Check the worker’s last action before starting a new request.",
  );
  await expect(
    page.getByRole("button", { name: /Retry work|Continue session/ }),
  ).toHaveCount(0);
  expect(await calls(page, "work")).toEqual([]);
});

test("a blocked continuation keeps the worker’s actual failure once", async ({
  page,
}) => {
  const reason = "Session is no longer bound.";
  await interruptedRequest(page, "unsafe", undefined, reason);
  await expect(page.getByRole("alert")).toHaveText(reason);
  await expect(page.getByText(reason, { exact: true })).toHaveCount(1);
  await expect(page.getByText(/Delivery was interrupted/)).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: /Retry work|Continue session/ }),
  ).toHaveCount(0);
  await page
    .getByRole("region", { name: "Agents", exact: true })
    .getByRole("button", { name: "View all" })
    .click();
  await expect(page.getByRole("dialog").getByRole("alert")).toHaveText(reason);
});

test("a retryable interruption keeps one message and the normal retry", async ({
  page,
}) => {
  await interruptedRequest(page, "retry");
  await expect(page.getByText(interruption, { exact: true })).toHaveCount(1);
  await page.getByRole("button", { name: "Retry work" }).click();
  await expect
    .poll(() => calls(page, "work"))
    .toEqual([
      expect.objectContaining({ action: "retry", workId: requestWork.id }),
    ]);
});

test("continuing an interrupted worker retains the original assignment", async ({
  page,
}) => {
  await interruptedRequest(page, "resume");
  await expect(page.getByRole("button", { name: "Retry work" })).toHaveCount(0);
  await page.getByRole("button", { name: "Continue session" }).click();
  await expect
    .poll(() => calls(page, "work"))
    .toEqual([
      expect.objectContaining({
        action: "resumeWorker",
        assignmentId: "write",
        workId: requestWork.id,
        messageId: requestWork.messageId,
        version: requestWork.version,
        agentVersion: 1,
      }),
    ]);
});

for (const failure of ["recovery_unavailable", "conflict"] as const) {
  test("recovery refreshes and distinguishes " + failure, async ({ page }) => {
    await interruptedRequest(page, "resume", failure);
    const before = (await calls(page, "workers")).length;
    await page.getByRole("button", { name: "Continue session" }).click();
    await expect
      .poll(async () => (await calls(page, "workers")).length)
      .toBeGreaterThan(before);
    if (failure === "recovery_unavailable") {
      await expect(
        page.getByRole("button", { name: /Retry work|Continue session/ }),
      ).toHaveCount(0);
      await expect(page.getByRole("alert")).toContainText(
        "before starting a new request",
      );
      await expect(page.getByText(/This request changed/)).toHaveCount(0);
    } else {
      await expect(
        page.getByText("This request changed. Review the latest version."),
      ).toBeVisible();
    }
  });
}
