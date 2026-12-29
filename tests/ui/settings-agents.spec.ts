import { expect, test, type Page } from "./support/test.js";
import {
  settingsFixture,
  openSettings,
  settingsCalls,
} from "./fixtures/settings.js";

async function setup(
  page: Page,
  mode:
    | "unavailable"
    | "coordinator"
    | "permissions"
    | "retry"
    | "empty"
    | "confirming"
    | "populated"
    | "denied"
    | "legacy"
    | "approval"
    | "isolation"
    | "varied"
    | "requested"
    | "switched" = "populated",
) {
  await settingsFixture(page, {
    openSettings: false,
    hostedConnections: {
      manageUrl:
        mode === "unavailable"
          ? "https://test.orka/hosted-mcp/connections"
          : undefined,
      connections: [
        {
          id: "connection",
          clientName: "Cursor",
          expiresAt: "2030-01-01T00:00:00Z",
          expired: false,
          lastUsedAt: null,
        },
      ],
    },
  });
  await page.evaluate((mode) => {
    const host = (window as any).__TAURI_INTERNALS__;
    const original = host.invoke;
    const calls: any[] = [];
    (window as any).agentActions = calls;
    const environment = {
      id: "studio",
      name: "Studio Mac",
      role: "executor",
      status: "verified",
      mode: "runner",
      kind: "local",
      operations: ["implement", "test"],
      grants: [
        {
          id: "website",
          projectId: "one",
          operations: ["implement", "test"],
          online: true,
          status: "verified",
        },
      ],
    };
    if (mode === "isolation")
      Object.assign(environment.grants[0], { approvalRevision: 4 });
    if (mode === "approval")
      Object.assign(environment.grants[0], {
        status: "pending",
        approvalRevision: 3,
      });
    if (mode === "varied") {
      environment.name = "Long".repeat(15);
      environment.grants.push({
        id: "docs",
        projectId: "docs",
        operations: ["test"],
        status: "verified",
        online: true,
      });
    }
    const data: any = {
      experimental: mode !== "denied",
      dispatchVersion: mode === "isolation" ? 1 : undefined,
      agentVersion: mode === "legacy" ? undefined : 1,
      bridgeVersion: 1,
      agentSetupPrompt:
        "Connect this bot to Thencee. Reuse its MCP connection. Call get_agent_setup with role coordinator. Verify unattended pickup before reporting success.",
      projects: [
        { id: "one", name: "Website" },
        { id: "docs", name: "Documentation" },
      ],
      connections: [
        {
          id: "connection",
          name: "Cursor",
          role: "coordinator",
          agentEligible: true,
          agentPrepared: true,
          projectIds: ["one"],
        },
      ],
      routineConnections: [
        { id: "routine", name: "Review connector", projectIds: ["one"] },
      ],
      localEnvironments: [{ id: "studio" }, { id: "cloud" }],
      agents:
        mode === "empty" || mode === "retry" || mode === "confirming"
          ? []
          : [
              {
                id: "agent",
                name: "Codex",
                provider: "codex",
                environments: [
                  environment,
                  {
                    ...environment,
                    id: "cloud",
                    kind: "cloud",
                    name: "Web workspace",
                    testPending: mode === "requested",
                    status: "pending",
                    operations: ["review"],
                    grants: [],
                  },
                ],
              },
              {
                id: "other",
                name: "Claude Code",
                provider: "claude",
                environments: [{ ...environment, id: "laptop", grants: [] }],
              },
              {
                id: "planner",
                name: "Grokbot",
                provider: "grok",
                environments: [
                  {
                    ...environment,
                    id: "coord",
                    role: "coordinator",
                    mode: "scheduled",
                    kind: "cloud",
                    name: "Planning",
                    connectionId: "connection",
                    operations: [],
                    grants: [],
                    status: "pending",
                    prompt: "Connect and test.",
                  },
                ],
              },
            ],
    };
    if (
      mode === "coordinator" ||
      mode === "permissions" ||
      mode === "unavailable"
    ) {
      const connection = data.connections[0];
      connection.agentEligible = false;
      connection.projectIds.push("docs");
      connection.dataTypes = ["inbox", "manage_inbox"];
      if (mode === "permissions")
        connection.dataTypes.push("context", "sessions", "skills");
      const coordinator = data.agents[2].environments[0];
      coordinator.status = "verified";
      coordinator.grants = [
        { ...environment.grants[0], operations: [], destinations: ["local"] },
      ];
    }
    (window as any).agentConnections = data.connections;
    host.invoke = async (command: string, args: any = {}) => {
      if (command !== "inbox_command") return original(command, args);
      if (args.action === "list")
        return {
          items: [],
          nextCursor: null,
          projects: [],
          privateAvailable: true,
        };
      if (args.action === "agents") return structuredClone(data);
      if (args.action === "previewCoordinator") {
        if (args.input?.prompt === data.agentSetupPrompt)
          throw { code: "unavailable" };
        return {};
      }
      if (args.action === "probeAgent")
        return {
          installed: true,
          signedIn: true,
          supported: true,
          operations:
            args.input?.kind === "local"
              ? ["investigate", "implement", "test", "review", "correct"]
              : ["investigate", "review"],
        };
      if (args.action !== "agent") return original(command, args);
      const input = args.input;
      calls.push(input);
      if (input.action === "connectAgent") {
        const agent = data.agents.find((a: any) => a.id === input.agentId) ?? {
          id: input.agentId,
          name: input.name,
          provider: input.provider,
          environments: [],
        };
        if (!data.agents.includes(agent)) data.agents.push(agent);
        agent.environments.push({
          ...environment,
          id: input.environmentId,
          mode: input.mode,
          role: input.provider === "grok" ? "coordinator" : "executor",
          connectionId: input.connectionId,
          kind: input.kind,
          name: input.environmentName,
          status: "pending",
          grants: [],
        });
        data.localEnvironments.push({ id: input.environmentId });
      }
      const env = data.agents
        .flatMap((a: any) => a.environments)
        .find((e: any) => e.id === input.environmentId);
      if (input.action === "verifyAgent") {
        if (
          mode === "retry" &&
          input.environmentId === data.agents[0].environments[1]?.id &&
          calls.length === 4
        )
          throw { code: "invalid_submission" };
        if (mode === "switched") throw { code: "provider_changed" };
        if (mode === "requested" && calls.length === 1)
          throw { code: "invalid_submission" };
        env.status = "verified";
        env.testPending = false;
      }
      if (input.action === "grantAgent")
        env.grants.push({
          id: input.executorId,
          projectId: input.projectId,
          operations: input.operations,
          destinations: input.destinations,
          online: true,
          status: mode === "confirming" ? "pending" : "verified",
        });
      if (input.action === "grantAgent" && mode === "confirming")
        (window as any).changeApproval = (state: string) => {
          env.grants[0].status = state;
        };
      if (input.action === "testAgent" && env.role === "coordinator") {
        env.testPending = true;
        (window as any).confirmPickup = () => {
          env.testPending = false;
          env.status = "verified";
        };
      }
      if (input.action === "reauthorizeAgent") env.status = "verified";
      if (input.action === "revokeAgent")
        data.agents.forEach(
          (agent: any) =>
            (agent.environments = agent.environments.filter(
              (e: any) => e.id !== input.environmentId,
            )),
        );
      if (input.action === "pauseAgent") env.status = "paused";
      return { id: input.environmentId };
    };
  }, mode);
  return openSettings(
    page,
    mode === "legacy" || mode === "denied" ? "Devices" : "My Agents",
  );
}
const actions = (page: Page) =>
  page.evaluate(
    () => (window as any).agentActions as Record<string, unknown>[],
  );
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });

test("My Agents requires both service eligibility and versioned discovery", async ({
  page,
}) => {
  for (const mode of ["legacy", "denied"] as const) {
    await setup(page, mode);
    await expect(button(page, "My Agents")).toHaveCount(0);
    await expect(button(page, "Devices")).toBeVisible();
  }
});
async function requestFolder(page: Page, mode: "confirming" | "empty") {
  await setup(page, mode);
  await button(page, "Connect agent").click();
  await page
    .locator(".agent-row")
    .filter({ hasText: "Codex" })
    .getByRole("button", { name: "Connect", exact: true })
    .click();
  await page.getByRole("checkbox", { name: /Codex Cloud/ }).uncheck();
  await button(page, "Continue").click();
  await button(page, "Authorize").click();
  await page.getByLabel("Environment name").fill("Studio Mac");
  await expect(button(page, "Allow local runs")).toBeDisabled();
  await button(page, "Check sign-in").click();
  await button(page, "Allow local runs").click();
  await button(page, "Choose access").click();
  await page.getByRole("checkbox", { name: "Website" }).check();
  await page.getByLabel("Project folder").selectOption({ index: 1 });
  await expect(button(page, "Review and test")).toBeDisabled();
  await page.getByRole("checkbox", { name: "Run tests" }).check();
  await button(page, "Review and test").click();
  await button(page, "Run test").click();
  await expect(button(page, "Save connection")).toBeEnabled();
  expect((await actions(page)).map((s) => s.action)).toEqual([
    "connectAgent",
    "verifyAgent",
  ]);
  await button(page, "Save connection").click();
}

test("Wait for matching project approval and never claim a paused grant", async ({
  page,
}) => {
  await requestFolder(page, "confirming");
  await expect(page.getByText("Waiting for approval")).toBeVisible();
  await expect(button(page, "Try in Inbox")).toHaveCount(0);
  await page.evaluate(() => (window as any).changeApproval("paused"));
  await button(page, "Refresh status").click();
  await expect(
    page.getByText("Project access changed", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Codex connected")).toHaveCount(0);
  await page.evaluate(() => (window as any).changeApproval("verified"));
  await button(page, "Refresh status").click();
  await expect(page.getByText("Codex connected")).toBeVisible();
  expect((await actions(page)).length).toEqual(3);
});

test("Connect once, then confirm a folder and narrow permissions", async ({
  page,
}) => {
  await requestFolder(page, "empty");
  await expect(page.getByText("Codex connected")).toBeVisible();
  await button(page, "Manage connection").click();
  await expect(page.getByText("Available", { exact: true })).toBeVisible();
  const steps = await actions(page);
  expect(steps.map((s) => s.action)).toEqual([
    "connectAgent",
    "verifyAgent",
    "grantAgent",
  ]);
  expect(steps[2]).toMatchObject({
    environmentId: steps[0].environmentId,
    projectId: "one",
    sourceId: "source-one",
    confirmed: true,
    operations: ["test"],
    agentVersion: 1,
  });
});
test("Separate cloud sign-in and pause leave the local environment alone", async ({
  page,
}) => {
  const settings = await setup(page);
  const cloud = settings.getByRole("region", { name: "Web workspace" });
  await expect(cloud.getByText("Needs test")).toBeVisible();
  await cloud.getByRole("button", { name: "Test" }).click();
  await button(page, "Check runner").click();
  await expect(button(page, "Add project")).toBeVisible();
  await page.keyboard.press("Escape");
  await cloud.getByRole("button", { name: "Pause" }).click();
  await button(page, "Pause access").click();
  await expect(cloud.getByText("Paused")).toBeVisible();
  await expect(settings.getByText("Available")).toBeVisible();
  expect((await actions(page)).map((s) => s.environmentId)).toEqual([
    "cloud",
    "cloud",
  ]);
});
test("Coordinator project grant has no technical operations", async ({
  page,
}) => {
  await setup(page);
  await page.getByRole("button", { name: /Grokbot/ }).click();
  await expect(page.getByText("Project context", { exact: true })).toHaveCount(
    0,
  );
  await button(page, "Manage access").click();
  await button(page, "Add project").click();
  await page
    .getByRole("combobox", { name: "Project", exact: true })
    .selectOption("one");
  await expect(page.getByRole("switch")).toHaveCount(0);
  await page.getByRole("checkbox", { name: "Local agents" }).check();
  await button(page, "Add project").click();
  await expect(page.getByText("Website", { exact: true })).toBeVisible();
  expect((await actions(page))[0]).toMatchObject({
    action: "grantAgent",
    environmentId: "coord",
    destinations: ["local"],
    operations: [],
  });
});

test("the paired Mac can finish a check requested from Dashboard after a failed sign-in", async ({
  page,
}) => {
  const settings = await setup(page, "requested");
  const card = settings.getByRole("region", { name: "Web workspace" });
  await expect(card.getByText("Check requested")).toBeVisible();
  await card.getByRole("button", { name: "Test" }).click();
  await button(page, "Check runner").click();
  await expect(page.getByText(/Check your sign-in/)).toBeVisible();
  await button(page, "Check runner").click();
  await expect(button(page, "Add project")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(card.getByText("Check requested")).toHaveCount(0);
  const [first, retry] = await actions(page);
  expect(retry.requestId).toBe(first.requestId);
});
test("switching provider accounts requires the original sign-in or new setup", async ({
  page,
}) => {
  const settings = await setup(page, "switched");
  await settings
    .getByRole("region", { name: "Web workspace" })
    .getByRole("button", { name: "Test" })
    .click();
  await button(page, "Check runner").click();
  await expect(page.getByText(/Sign in with the account paired/)).toBeVisible();
  await expect(button(page, "Add project")).toHaveCount(0);
});

test("an approval uses the reviewed grant revision and exact folder", async ({
  page,
}) => {
  const settings = await setup(page, "approval");
  await settings
    .getByRole("region", { name: "Studio Mac" })
    .getByRole("button", { name: "Manage access" })
    .click();
  await button(page, "Approve folder").click();
  await page.getByLabel("Project folder").selectOption({ index: 1 });
  await expect(page.getByRole("switch", { name: "Testing" })).toBeDisabled();
  await button(page, "Approve folder").click();
  await expect(
    page.getByRole("dialog", { name: "Manage access" }),
  ).toBeVisible();
  expect((await actions(page))[0]).toMatchObject({
    action: "approveAgent",
    approvalRevision: 3,
    sourceId: "source-one",
    executorId: "website",
    operations: ["implement", "test"],
  });
});

test("different project permissions remain distinct in a narrow window", async ({
  page,
}) => {
  await page.setViewportSize({ width: 820, height: 660 });
  const settings = await setup(page, "varied");
  await expect(settings.getByText(/Access varies by project/)).toBeVisible();
  const card = settings.getByRole("region", { name: /LongLong/ });
  expect(await card.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  );
  await card.getByRole("button", { name: "Manage access" }).click();
  await expect(
    page.getByText("Available · Testing", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Available · Implementation, Testing"),
  ).toBeVisible();
});
test("One paste, local delegation and a matching unattended bridge pickup", async ({
  page,
}) => {
  await setup(page, "empty");
  await expect(button(page, "Copy prompt")).toBeVisible();
  await button(page, "Preview in Grokbot").click();
  await expect(page.getByText(/Couldn’t open Grokbot/)).toBeVisible();
  await button(page, "Continue in Thencee").click();
  await expect(page.getByLabel("Bot connection")).toHaveValue("connection");
  await page.getByRole("checkbox", { name: "Website" }).check();
  await page.getByRole("checkbox", { name: /Local agents/ }).check();
  await expect(button(page, "Allow access")).toBeDisabled();
  await page.getByRole("checkbox", { name: /I limited/ }).check();
  await button(page, "Allow access").click();
  await page.getByRole("radio", { name: /Local bridge/ }).check();
  await button(page, "Set up local bridge").click();
  await page
    .locator(".agent-card")
    .getByLabel("Webhook URL")
    .fill("https://example.invalid/routine");
  await page.locator(".agent-card").getByLabel("Webhook key").fill("test-only");
  await button(page, "Use this Mac").click();
  await button(page, "Continue").click();
  await button(page, "Run test").click();
  await expect(page.getByText("Waiting for unattended pickup")).toBeVisible();
  await expect(button(page, "Done")).toHaveCount(0);
  await page.evaluate(() => (window as any).confirmPickup());
  await button(page, "Refresh status").click();
  await button(page, "Done").click();
  await expect(page.getByText("Grokbot connected")).toBeVisible();
  const [connect, grant, test] = await actions(page);
  expect(connect).toMatchObject({
    mode: "bridge",
    provider: "grok",
    connectionId: "connection",
  });
  expect(grant).toMatchObject({ operations: [], destinations: ["local"] });
  expect(test).toMatchObject({
    action: "testAgent",
    mode: "bridge",
    confirmed: true,
  });
  expect(test).not.toHaveProperty("executorId");
});
test("separate runner checks and independent access for local and cloud", async ({
  page,
}) => {
  await setup(page, "retry");
  await page.getByRole("button", { name: /Codex/ }).click();
  await button(page, "Continue").click();
  await button(page, "Authorize").click();
  await button(page, "Check sign-in").click();
  await button(page, "Allow local runs").click();
  await expect(button(page, "Choose access")).toBeDisabled();
  await button(page, "Choose runner").click();
  await page.getByLabel("Cloud environment ID").fill("cloud-workspace");
  await button(page, "Check sign-in").click();
  await button(page, "Link Codex Cloud").click();
  await button(page, "Choose access").click();
  for (const name of ["This Mac", "Codex Cloud"]) {
    const panel = page.getByRole("region", { name, exact: true });
    await panel.getByRole("checkbox", { name: "Website" }).check();
    await panel.getByLabel("Project folder").selectOption({ index: 1 });
    await panel
      .getByRole("checkbox", {
        name: name === "This Mac" ? "Run tests" : "Review",
      })
      .check();
  }
  await expect(
    page
      .getByRole("region", { name: "Codex Cloud" })
      .getByRole("checkbox", { name: "Implement" }),
  ).toBeDisabled();
  await button(page, "Review and test").click();
  await button(page, "Run test").click();
  await expect(page.getByText(/Check your sign-in/)).toBeVisible();
  await button(page, "Retry").click();
  await button(page, "Save connection").click();
  await expect(page.getByText("Codex connected")).toBeVisible();
  const calls = await actions(page);
  expect(calls[3].requestId).toBe(calls[4].requestId);
  calls.splice(3, 1);
  expect(calls.map((v) => v.action)).toEqual([
    "connectAgent",
    "verifyAgent",
    "connectAgent",
    "verifyAgent",
    "grantAgent",
    "grantAgent",
  ]);
  expect(calls[0].agentId).toEqual(calls[2].agentId);
  expect(calls[0].environmentId).not.toEqual(calls[2].environmentId);
  expect(calls[4].operations).toEqual(["test"]);
  expect(calls[5].operations).toEqual(["review"]);
  await button(page, "Try in Inbox").click();
  await expect(page.getByRole("dialog", { name: "Settings" })).toHaveCount(0);
  await expect(button(page, "New message")).toBeEnabled();
});
test("Resume needs explicit authorization, then disconnect leaves other environments alone", async ({
  page,
}) => {
  const dialog = await setup(page);
  const card = dialog.getByRole("region", { name: "Studio Mac" });
  await card.getByRole("button", { name: "Pause" }).click();
  await button(page, "Pause access").click();
  await card.getByRole("button", { name: "Resume" }).click();
  expect((await actions(page)).map((v) => v.action)).toEqual(["pauseAgent"]);
  await button(page, "Reauthorize").click();
  await expect(
    page.getByRole("dialog", { name: "Manage access" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await card.getByRole("button", { name: "Manage", exact: true }).click();
  await button(page, "Disconnect").click();
  await page
    .getByRole("dialog", { name: /Disconnect Studio Mac/ })
    .getByRole("button", { name: "Disconnect", exact: true })
    .click();
  await expect(card).toHaveCount(0);
  await expect(
    dialog.getByRole("region", { name: "Web workspace" }),
  ).toBeVisible();
  expect((await actions(page)).map((v) => v.action)).toEqual([
    "pauseAgent",
    "reauthorizeAgent",
    "revokeAgent",
  ]);
});

test("A cloud routine uses its dedicated connection and keeps the trigger token out of grants", async ({
  page,
}) => {
  await setup(page, "empty");
  await page.getByRole("button", { name: /Claude Code/ }).click();
  await page.getByRole("checkbox", { name: /This Mac/ }).uncheck();
  await button(page, "Continue").click();
  await button(page, "Set up routine").click();
  await page.getByLabel("Routine trigger ID or URL").fill("review-routine");
  await page.getByLabel("Dedicated connection").selectOption("routine");
  await page.getByLabel("Routine trigger token").fill("fixture-only");
  await button(page, "Check sign-in").click();
  await button(page, "Link Claude Code Cloud").click();
  await button(page, "Choose access").click();
  await page.getByRole("checkbox", { name: "Website" }).check();
  await page.getByLabel("Project folder").selectOption({ index: 1 });
  await page.getByRole("checkbox", { name: "Review" }).check();
  await button(page, "Review and test").click();
  await button(page, "Run test").click();
  await button(page, "Save connection").click();
  await expect(page.getByText("Claude Code connected")).toBeVisible();
  const [connect, verify, grant] = await actions(page);
  expect(connect).toMatchObject({
    kind: "cloud",
    provider: "claude",
    connectionId: "routine",
    routineKey: "fixture-only",
  });
  expect(verify).not.toHaveProperty("routineKey");
  expect(grant).not.toHaveProperty("routineKey");
  expect(grant.operations).toEqual(["review"]);
});

test("Coordinator permissions follow the owner’s connection, separate from assignments", async ({
  page,
}) => {
  await setup(page, "coordinator");
  await page.getByRole("button", { name: /Grokbot/ }).click();
  const card = page.getByRole("region", { name: "Planning" });
  await expect(card.getByText("Coordinator", { exact: true })).toBeVisible();
  await expect(card.getByText("Website, Documentation")).toBeVisible();
  await expect(card.getByText("Off", { exact: true })).toBeVisible();
  const enable = button(page, "Enable project context");
  await enable.focus();
  await page.keyboard.press("Enter");
  await expect
    .poll(async () =>
      (await settingsCalls(page)).filter(
        ({ command }) => command === "open_web_link",
      ),
    )
    .toEqual([
      {
        command: "open_web_link",
        args: {
          url: "https://dashboard.test.orka/connections?agentAccess=connection",
        },
      },
    ]);
  await expect(enable).toBeEnabled();
  await page.evaluate(() => {
    (window as any).agentConnections[0].dataTypes.push("sessions");
    window.dispatchEvent(new Event("focus"));
  });
  await expect(button(page, "Manage permissions")).toBeVisible();
  await expect(card.getByText("Read sessions. Updates are off.")).toBeVisible();
  await page.evaluate(() => {
    (window as any).agentConnections[0].dataTypes.push(
      "context",
      "propose_updates",
      "update_memories",
    );
  });
  await button(page, "Refresh status").click();
  await expect(
    card.getByText(/Can create and edit Team memories and update plans/),
  ).toBeVisible();
  expect(await actions(page)).toEqual([]);
});

test("Permissions require a current account and Dashboard, with a retry after an unavailable service", async ({
  page,
}) => {
  await setup(page, "unavailable");
  await page.getByRole("button", { name: /Grokbot/ }).click();
  await button(page, "Enable project context").click();
  await expect(page.getByText(/Couldn’t open permissions/)).toBeVisible();
  expect(
    (await settingsCalls(page)).some(
      ({ command }) => command === "open_web_link",
    ),
  ).toBe(false);
  await setup(page, "permissions");
  await page.getByRole("button", { name: /Grokbot/ }).click();
  await page.evaluate(() => {
    (window as any).settingsControls.hostedConnectionsError = "Unavailable";
  });
  await button(page, "Manage permissions").click();
  await expect(page.getByText(/Couldn’t open permissions/)).toBeVisible();
  await button(page, "Manage permissions").click();
  await expect
    .poll(async () =>
      (await settingsCalls(page)).some(
        ({ command }) => command === "open_web_link",
      ),
    )
    .toBe(true);
  await expect(page.getByText(/Couldn’t open permissions/)).toHaveCount(0);
  expect(await actions(page)).toEqual([]);
});

test("Require an explicit choice between prepared bots and never switch if one becomes unavailable", async ({
  page,
}) => {
  await setup(page, "empty");
  await page.evaluate(() => {
    const options = (window as any).agentConnections;
    options.push({
      ...options[0],
      id: "another",
      name: "Cursor 2",
      projectIds: ["docs"],
    });
  });
  await button(page, "Continue in Thencee").click();
  const picker = page.getByLabel("Bot connection");
  await expect(picker.locator("option")).toHaveCount(3);
  await expect(picker).toHaveValue("");
  await picker.selectOption("another");
  await expect(
    page.getByRole("checkbox", { name: "Documentation" }),
  ).toBeVisible();
  await expect(page.getByRole("checkbox", { name: "Website" })).toHaveCount(0);
  await page.evaluate(() => {
    (window as any).agentConnections[1].agentEligible = false;
  });
  await button(page, "Refresh connections").click();
  await expect(picker).toHaveValue("");
  await expect(button(page, "Allow access")).toBeDisabled();
  await expect(
    page.getByRole("checkbox", { name: "Documentation" }),
  ).toHaveCount(0);
});

test("A paused coordinator shows saved scope without implying active permissions", async ({
  page,
}) => {
  await page.setViewportSize({ width: 820, height: 660 });
  await setup(page, "permissions");
  await page.getByRole("button", { name: /Grokbot/ }).click();
  const card = page.getByRole("region", { name: "Planning" });
  await expect(
    card.getByText(
      "Read memories, plans, instructions, sessions, and skills. Updates are off.",
    ),
  ).toBeVisible();
  expect(await card.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  );
  await card.getByRole("button", { name: "Pause" }).click();
  await button(page, "Pause access").click();
  await expect(card.locator(".agent-inset").getByText("Paused")).toBeVisible();
  await page.evaluate(() => {
    (window as any).agentConnections[0].role = "direct";
  });
  await button(page, "Refresh status").click();
  await expect(button(page, "Manage permissions")).toHaveCount(0);
});

test("isolated checkouts require explicit approval for an existing folder", async ({
  page,
}) => {
  const settings = await setup(page, "isolation");
  await settings
    .getByRole("region", { name: "Studio Mac" })
    .getByRole("button", { name: "Manage access" })
    .click();
  await button(page, "Folder settings").click();
  const isolation = page.getByRole("switch", {
    name: "Allow isolated Git worktrees",
  });
  await expect(isolation).not.toBeChecked();
  await isolation.click();
  await expect(button(page, "Approve folder")).toBeDisabled();
  await page.getByLabel("Project folder").selectOption({ index: 1 });
  await expect(page.getByRole("switch", { name: "Testing" })).toBeDisabled();
  await button(page, "Approve folder").click();
  expect((await actions(page))[0]).toMatchObject({
    action: "approveAgent",
    executorId: "website",
    approvalRevision: 4,
    sourceId: "source-one",
    allowWorktree: true,
    operations: ["implement", "test"],
  });
});
