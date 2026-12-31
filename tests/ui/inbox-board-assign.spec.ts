import { expect, test } from "./support/test.js";
import {
  inboxAgents,
  inboxFixture,
  inboxWorkers,
  type InboxFixture,
} from "./fixtures/inbox.js";

test("assignment confirms instructions once and retries the assignment independently", async ({
  page,
}) => {
  const agent = { ...inboxAgents[0], name: "Planner", coordinator: true };
  await inboxFixture(page, {
    firstRequest: { title: "Assignment retry", body: "Original request only." },
    assignableAgents: [agent, inboxAgents[1]],
    workers: {
      ...inboxWorkers,
      coordinationVersion: 1,
      orchestrationVersion: 1,
    },
    failReplyOnce: true,
  });
  await page.evaluate(() => {
    const tauri = (
      window as unknown as {
        __TAURI_INTERNALS__: {
          invoke: (
            name: string,
            args?: {
              action: string;
              input: Record<string, unknown>;
            },
          ) => Promise<unknown>;
        };
      }
    ).__TAURI_INTERNALS__;
    const invoke = tauri.invoke;
    let assignmentAttempts = 0;
    tauri.invoke = async (name, args) => {
      if (
        name === "inbox_command" &&
        args?.action === "update" &&
        args.input.action === "assign"
      ) {
        assignmentAttempts++;
        if (assignmentAttempts === 1) throw { code: "request_failed" };
        if (assignmentAttempts === 2) {
          await invoke(name, args);
          throw { code: "request_failed" };
        }
      }
      return invoke(name, args);
    };
  });
  await page.getByRole("button", { name: "Inbox", exact: true }).click();
  await page.getByRole("button", { name: /^Assignment retry/ }).click();
  await page
    .getByRole("region", { name: "Reading pane" })
    .getByRole("button", { name: /^(Assign|Assign agent|Assign to agent)$/ })
    .click();
  const dialog = page.getByRole("dialog", { name: "Assign work" });
  await dialog.getByRole("combobox", { name: "Agent" }).click();
  await page.getByRole("option", { name: agent.name, exact: true }).click();
  const instructions = dialog.getByRole("textbox", { name: "Instructions" });
  await expect(dialog.getByRole("textbox")).toHaveCount(1);
  await instructions.fill("Inspect the latest version first.");
  await dialog.getByRole("button", { name: "Assign", exact: true }).click();
  await expect(
    dialog.getByText("Couldn’t confirm the instructions.", { exact: false }),
  ).toBeVisible();
  const changes = () =>
    page.evaluate(() => {
      const state = (window as unknown as InboxFixture).inboxState;
      return {
        calls: state.calls.filter(
          ({ action }) => action === "reply" || action === "update",
        ),
        body: state.items[0].body,
        replies: state.replies,
        status: state.items[0].status,
      };
    });
  const lostReply = await changes();
  expect(lostReply.calls.map(({ action }) => action)).toEqual(["reply"]);
  expect(lostReply.replies).toHaveLength(1);
  expect(lostReply.status).toBe("open");
  await dialog.getByRole("button", { name: "Retry assignment" }).click();
  await expect(
    dialog.getByText("Couldn’t confirm the assignment.", { exact: false }),
  ).toBeVisible();
  await expect(instructions).toHaveValue("Inspect the latest version first.");
  const lostAssignment = await changes();
  expect(lostAssignment.calls.map(({ action }) => action)).toEqual([
    "reply",
    "reply",
  ]);
  expect(lostAssignment.calls[1].input).toEqual(lostAssignment.calls[0].input);
  expect(lostAssignment.status).toBe("open");
  await dialog.getByRole("button", { name: "Retry assignment" }).click();
  await expect(
    dialog.getByText("Couldn’t confirm the assignment.", { exact: false }),
  ).toBeVisible();
  expect((await changes()).status).toBe("claimed");
  await dialog.getByRole("button", { name: "Retry assignment" }).click();
  await expect(dialog).toHaveCount(0);
  const result = await changes();
  expect(result.calls.map(({ action }) => action)).toEqual([
    "reply",
    "reply",
    "update",
  ]);
  expect(result.calls[2].input).toMatchObject({
    action: "assign",
    agentConnectionId: agent.id,
  });
  expect(result.replies).toHaveLength(1);
  expect(result.replies[0].body).toBe("Inspect the latest version first.");
  expect(result.body).toBe("Original request only.");
  expect(result.status).toBe("claimed");
});

test("private work starts from one agent choice and one instruction field", async ({
  page,
}) => {
  const worker = inboxWorkers.workers[0];
  await inboxFixture(page, {
    firstRequest: { title: "Private work", body: "Review the sample." },
    workers: {
      ...inboxWorkers,
      workers: [worker],
      coordinationVersion: 1,
      orchestrationVersion: 1,
    },
  });
  await page.getByRole("button", { name: "Inbox", exact: true }).click();
  await page.getByRole("button", { name: /^Private work/ }).click();
  await page
    .getByRole("region", { name: "Reading pane" })
    .getByRole("button", { name: /^(Assign|Assign agent)$/ })
    .click();
  const dialog = page.getByRole("dialog", { name: "Assign work" });
  await expect(dialog.getByRole("combobox")).toHaveCount(1);
  await expect(dialog.getByRole("combobox", { name: "Agent" })).toHaveText(
    worker.name,
  );
  await expect(dialog.getByRole("textbox")).toHaveCount(1);
  const instructions = dialog.getByRole("textbox", { name: "Instructions" });
  await expect(instructions).toHaveValue("Review the sample.");
  await instructions.fill("Review the latest sample and report findings.");
  await dialog.getByRole("button", { name: "Assign", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const [input] = await page.evaluate(() =>
    (window as unknown as InboxFixture).inboxState.calls
      .filter(({ action }) => action === "work")
      .map(({ input }) => input),
  );
  expect(input).toMatchObject({
    action: "start",
    workerId: worker.id,
    goal: "Review the latest sample and report findings.",
  });
  expect(input).not.toHaveProperty("routing");
  expect(input).not.toHaveProperty("checklist");
  expect(input).not.toHaveProperty("target");
});
