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
async function open(page: Page) {
  await page.getByRole("button", { name: "Inbox", exact: true }).click();
  await page.getByRole("button", { name: /^Try a teammate/ }).click();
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
  await page.getByRole("button", { name: "Assign to Review agent" }).click();
  await expect(
    page.getByRole("combobox", { name: "Agent", exact: true }),
  ).toHaveValue(requestWork.workerId);
  await page.getByRole("button", { name: "Send to agent" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const [request] = await calls(page, "work");
  expect(request.workerId).toBe(requestWork.workerId);
  expect(request).not.toHaveProperty("routing");
  expect(request).not.toHaveProperty("executorIds");
});

test("an open message offers an enabled coordinator directly in the agent menu", async ({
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
  await open(page);
  const picker = page.getByRole("button", { name: "Assign to agent" });
  await expect(picker).toBeVisible();
  await expect(page.getByRole("button", { name: "Assign to me" })).toHaveCount(
    0,
  );
  await picker.click();
  await expect(
    page.getByRole("menuitem", { name: "Assign to me" }),
  ).toBeVisible();
  await expect(
    page.getByRole("menuitem", { name: /Messaging only/ }),
  ).toBeVisible();
  await page
    .getByRole("menuitem", { name: planner.name + " · Orchestrator" })
    .click();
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
  await open(page);
  await page.getByRole("button", { name: "Assign to agent" }).click();
  await page.getByRole("menuitem", { name: "Assign to me" }).click();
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
  await page.getByRole("button", { name: "Start work" }).click();
  await page
    .getByRole("combobox", { name: "Agent", exact: true })
    .selectOption("coordinated/planner");
  await expect(page.getByRole("switch")).toHaveCount(2);
  await page.getByRole("switch", { name: /Workspace/ }).check();
  const send = page.getByRole("button", { name: "Send to agent" });
  await expect(send).toBeDisabled();
  await page.getByRole("switch", { name: /Reviewer/ }).check();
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
  await expect(page.getByText(/Coordinated by Planner/)).toBeVisible();
  await page.getByRole("button", { name: /^Agents \d/ }).click();
  await expect(page.getByText("Planner · Coordinator")).toBeVisible();
});

test("one offline local agent can queue only an allowed operation", async ({
  page,
}) => {
  await inboxFixture(page, {
    workers: {
      ...directory,
      workers: [],
      coordinators: [],
      executors: [{ ...executor, online: false }],
    },
    firstRequest,
  });
  await open(page);
  await page.getByRole("button", { name: "Start work" }).click();
  await page
    .getByRole("combobox", { name: "Agent", exact: true })
    .selectOption("local/author");
  const send = page.getByRole("button", { name: "Send to agent" });
  await expect(send).toBeDisabled();
  await expect(page.getByRole("option", { name: "Review" })).toHaveCount(0);
  await page
    .getByRole("combobox", { name: "Operation", exact: true })
    .selectOption("investigate");
  await send.click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await calls(page, "work")).toEqual([
    expect.objectContaining({
      workerId: "author",
      executorIds: ["author"],
      routing: "local",
      operation: "investigate",
      orchestrationVersion: 1,
    }),
  ]);
});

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
  await page.getByRole("button", { name: "Assign to Review agent" }).click();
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
    page.getByRole("button", { name: "Manage agents" }),
  ).toBeInViewport({ ratio: 1 });
  await expect(
    page.getByRole("button", { name: "New message" }),
  ).toBeInViewport({ ratio: 1 });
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

async function threadFixture(
  page: Page,
  state:
    | "selecting"
    | "clarifying"
    | "asking"
    | "decision"
    | "writing"
    | "freeDecision",
  claimedByYou = true,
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
              status: state === "writing" ? "running" : "waiting",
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
    threadReplies: 2,
  });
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
  await page.getByRole("button", { name: "Back to Inbox" }).click();
  await page.getByRole("button", { name: /^Requests/ }).click();
  await expect(page.getByText("0 of 0")).toHaveCount(0);
  await page.getByRole("button", { name: /^Try a teammate/ }).click();
  await expect(
    page.getByText("Waiting for coordinator", { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: /^Progress/ })).toHaveCount(0);
  await expect(
    page.getByText(/waiting for your decision|waiting for you/i),
  ).toHaveCount(0);
  await page.getByRole("button", { name: /^Agents \d/ }).click();
  await expect(page.getByRole("dialog")).toContainText(
    "Waiting for coordinator",
  );
});

test("a running MCP task needs no category, sequence or extra reviewer", async ({
  page,
}) => {
  await threadFixture(page, "writing");
  await page.getByRole("button", { name: /^Requests/ }).click();
  await page.getByRole("button", { name: /^Try a teammate/ }).click();
  const request = page.getByRole("region", { name: "Private agent work" });
  await expect(request.getByText("Scribe", { exact: true })).toBeVisible();
  await expect(request.getByRole("status")).toHaveText("Working");
  await page.getByRole("button", { name: /^Agents \d/ }).click();
  const details = page.getByRole("dialog");
  await expect(details).toContainText("Scribe · Task · Working");
  await expect(details).toContainText("MCP");
});

test("request details remain available before a worker is chosen", async ({
  page,
}) => {
  await threadFixture(page, "selecting");
  await page.getByRole("button", { name: /^Requests/ }).click();
  await expect(page.getByText("0 of 4")).toHaveCount(0);
  await page.getByRole("button", { name: /^Try a teammate/ }).click();
  await expect(page.getByRole("button", { name: /^Progress/ })).toHaveCount(0);
  await page.getByText("Checkpoints", { exact: true }).click();
  await expect(page.getByText(requestWork.brief.steps[0].label)).toBeVisible();
  await page.getByRole("button", { name: /^Agents \d/ }).click();
  const details = page.getByRole("dialog");
  await expect(details).toContainText("Planner · Coordinator");
  await expect(details).toContainText("Waiting for an assignment.");
});

test("a coordinator question opens the original thread from Requests", async ({
  page,
}) => {
  await threadFixture(page, "asking");
  await page.getByRole("button", { name: /^Requests/ }).click();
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
  await expect(
    page.getByRole("button", { name: "Allow within limits" }),
  ).toBeVisible();
  await expect(reply).toBeHidden();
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
  await page.getByRole("button", { name: "Request brief" }).click();
  await expect(page.getByRole("button", { name: "Cancel work" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Edit brief" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  const allow = page.getByRole("button", { name: "Allow within limits" });
  await expect(allow).toBeEnabled();
  await expect(allow).not.toHaveClass(/th-button--primary/);
  await expect(page.getByRole("button", { name: "Keep on hold" })).toHaveClass(
    /th-button--primary/,
  );
  await allow.click();
  await page.getByRole("button", { name: "Send answer" }).click();
  await expect.poll(async () => (await calls(page, "work")).length).toBe(1);
  expect(await calls(page, "reply")).toEqual([]);
});

test("the owner can answer privately when the MCP orchestrator is absent from the picker", async ({
  page,
}) => {
  await threadFixture(page, "freeDecision");
  await page.getByRole("button", { name: /^Requests/ }).click();
  await page.getByRole("button", { name: /^Try a teammate/ }).click();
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
  await page.getByRole("button", { name: /^Requests/ }).click();
  await page.getByRole("button", { name: /^Try a teammate/ }).click();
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
  await expect(page.getByText("Workspace needs your approval")).toBeVisible();
  await page.getByRole("button", { name: "Allow once" }).click();
  await expect(page.getByText("Workspace needs your approval")).toHaveCount(0);
  expect(await calls(page, "executorApproval")).toEqual([
    { executorId: "author", approvalId: "edit", allow: true },
  ]);
  await page.getByRole("button", { name: /^Agents \d/ }).click();
  await page.getByRole("button", { name: "Open session" }).click();
  await expect(page.getByText("Observed a delayed save.")).toBeVisible();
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
  await page.getByRole("button", { name: "Your view" }).click();
  await page.getByRole("button", { name: "Request brief" }).click();
  await expect(page.getByRole("button", { name: "Cancel work" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Edit brief" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Decisions 1" }).click();
  await expect(
    page.getByRole("button", { name: "Replace decision" }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Allow within limits" }).click();
  await expect(
    page.getByText("The agent has read-only access.", { exact: false }),
  ).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Send answer" })).toBeEnabled();
});

test("cloud execution requires the full revision and preserves the chosen grant", async ({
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
  await page.getByRole("button", { name: "Start work" }).click();
  await page
    .getByRole("combobox", { name: "Agent", exact: true })
    .selectOption("local/author");
  await page
    .getByRole("combobox", { name: "Operation", exact: true })
    .selectOption("investigate");
  const revision = page.getByRole("textbox", { name: "Revision" });
  const send = page.getByRole("button", { name: "Send to agent" });
  await revision.fill("main");
  await expect(send).toBeDisabled();
  await revision.fill("a".repeat(40));
  await send.click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect((await calls(page, "work"))[0]).toMatchObject({
    agentVersion: 1,
    executorIds: ["author"],
    revision: "a".repeat(40),
  });
});
for (const choice of ["implement", "investigate", "owner"]) {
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
            reviewer,
            { ...reviewer, id: "cloud", kind: "cloud", name: "Cloud reviewer" },
          ],
        },
        firstRequest,
      });
      await open(page);
      await page.getByRole("button", { name: "Start work" }).click();
      await page
        .getByRole("combobox", { name: "Agent", exact: true })
        .selectOption("coordinated/planner");
      await expect(
        page.getByRole("option", { name: /Cloud reviewer/ }),
      ).toHaveCount(1);
      await page.getByLabel("Delegate work to").selectOption("author");
      await page
        .getByLabel("Operation", { exact: true })
        .selectOption(operation);
      const send = page.getByRole("button", { name: "Send to agent" });
      if (operation === "implement") {
        await expect(send).toBeDisabled();
        await page
          .getByLabel("Independent review")
          .selectOption(choice === "owner" ? "owner" : "peer");
      }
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
          brief: { ...requestWork.brief, ownerReview: review },
        },
      },
    });
    await open(page);
    await expect(
      page.getByRole("region", { name: "Your review" }),
    ).toContainText(review.snapshot);
    await expect(
      page.getByRole("button", { name: "Allow within limits" }),
    ).toHaveCount(0);
    const approve = page.getByRole("button", { name: "Approve changes" });
    const change = page.getByRole("button", { name: "Request changes" });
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
