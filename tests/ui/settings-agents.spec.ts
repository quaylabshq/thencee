import { expect, test, type Page, type Locator } from "./support/test.js";
import { settingsFixture, openSettings } from "./fixtures/settings.js";

async function setup(
  page: Page,
  mode:
    | "retry"
    | "empty"
    | "confirming"
    | "populated"
    | "denied"
    | "legacy"
    | "approval"
    | "varied"
    | "mcp"
    | "unconnected"
    | "cloudOnly"
    | "githubExpired"
    | "requested"
    | "switched" = "populated",
  fromInbox = false,
) {
  await settingsFixture(page, { openSettings: false });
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
          inboxThreads: true,
          status: "verified",
        },
      ],
    };
    if (mode === "requested") Object.assign(environment, { testPending: true });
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
        inboxThreads: true,
      });
    }
    const data: any = {
      experimental: mode !== "denied",
      agentVersion: mode === "legacy" ? undefined : 1,
      bridgeVersion: 1,
      agentSetupPrompt:
        "Connect me to Thencee Inbox as a coordinator only. Add a dedicated Thencee connection. Call get_agent_setup with role coordinator. Verify unattended pickup before reporting success.",
      projects: [
        { id: "one", name: "Website" },
        { id: "docs", name: "Documentation" },
      ],
      connections: [
        {
          id: "connection",
          name: "Dedicated",
          agentEligible: true,
          agentPrepared: true,
          projectIds: ["one"],
        },
      ],
      cloudVersion: 1,
      cloudInboxVersion: 1,
      cloudSubscriptionVersion: 1,
      cloudConnections: ["codex", "claude"].map((provider) => ({
        id: "link-" + provider,
        name: "Dedicated " + provider,
        provider,
        projectIds: ["one"],
        inboxOperations: ["task"],
      })),
      routineConnectorUrl: "https://example.test/mcp",
      localEnvironments: [
        {
          id: "studio",
          localSettings: {
            runWithoutApprovalPrompts: false,
            model: "",
            effort: "",
          },
        },
      ],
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
                    hosted: true,
                    subscribed: true,
                    wakeStatus: "received",
                    projectIds: ["one"],
                    setupPrompt: "Subscribe in the cloud.",
                    status: "pending",
                    operations: ["task"],
                    grants: [
                      {
                        id: "hosted",
                        status: "pending",
                        projectId: "one",
                        allowInboxWork: true,
                        operations: ["task"],
                        approvalRevision: 1,
                      },
                    ],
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
    if (mode === "mcp") {
      data.inboxRegistrationVersion = 1;
      data.routineConnectorUrl = "https://example.test/mcp";
      data.mcpOrchestratorSetupPrompt = "Register an orchestrator through MCP.";
      data.mcpWorkerSetupPrompt = "Register a worker through MCP.";
      data.agents.push(
        {
          id: "scribe",
          name: "Scribe",
          provider: "mcp",
          environments: [
            {
              id: "remote",
              name: "Editorial",
              kind: "cloud",
              role: "executor",
              mode: "runner",
              projectIds: ["docs"],
              connectionId: "worker-connector",
              operations: ["task"],
              grants: [],
              status: "pending",
            },
          ],
        },
        {
          id: "lead",
          name: "Lead",
          provider: "mcp",
          environments: [
            {
              id: "leader",
              name: "Coordinator",
              kind: "local",
              role: "coordinator",
              mode: "scheduled",
              projectIds: ["one"],
              connectionId: "lead-connector",
              operations: [],
              status: "verified",
              grants: [
                {
                  id: "lead-grant",
                  projectId: "one",
                  approvalRevision: 3,
                  status: "verified",
                  destinations: ["cloud"],
                  operations: [],
                },
              ],
            },
          ],
        },
      );
      (window as any).registerWorker = () => {
        const grant = environment.grants[0];
        data.agents.push({
          id: "new-worker",
          name: "New worker",
          provider: "mcp",
          environments: [
            {
              ...environment,
              id: "new-worker-env",
              projectIds: ["docs"],
              grants: [
                grant,
                {
                  ...grant,
                  id: "docs",
                  projectId: "docs",
                  inboxThreads: false,
                },
              ],
            },
          ],
        });
      };
    }
    if (mode === "cloudOnly") data.agents[0].environments.shift();
    if (mode === "githubExpired") {
      const env = data.agents[0].environments[1];
      env.status = "verified";
      Object.assign(env.grants[0], {
        status: "paused",
        projectPaused: false,
        repository: "sample/notes",
        error: "Reconnect GitHub to use this repository.",
      });
    }
    if (mode === "unconnected") {
      const connections = data.cloudConnections;
      data.agents = [];
      data.cloudConnections = [];
      (window as any).connectWorker = () => {
        data.cloudConnections = connections;
      };
    }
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
      if (input.action === "localWorkerModels")
        return {
          models: [
            { id: "core", name: "Core", efforts: ["low", "high"] },
            { id: "quick", name: "Quick", efforts: [] },
          ],
        };
      calls.push(input);
      if (input.action === "setLocalWorkerSettings") {
        const local = data.localEnvironments.find(
          (item: any) => item.id === input.environmentId,
        );
        Object.assign(local.localSettings, input.localSettings);
        return { ok: true };
      }
      if (input.action === "connectCloudAgent") {
        data.agents.push({
          id: input.agentId,
          provider: input.provider,
          name: input.name,
          environments: [
            {
              id: input.environmentId,
              kind: "cloud",
              role: "executor",
              mode: "runner",
              name: input.environmentName,
              providerEnvironment: input.providerEnvironment,
              hosted: true,
              projectIds: ["one"],
              status: "pending",
              setupPrompt: "Answer via MCP.",
              subscribed: true,
              operations: ["task"],
              grants: [
                {
                  id: input.executorId,
                  status: "pending",
                  allowInboxWork: true,
                  operations: ["task"],
                  approvalRevision: 3,
                  projectId: input.projectId,
                },
              ],
            },
          ],
        });
      }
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
        data.localEnvironments.push({
          id: input.environmentId,
          localSettings: input.localSettings,
        });
      }
      const env = data.agents
        .flatMap((a: any) => a.environments)
        .find((e: any) => e.id === input.environmentId);
      if (input.action === "probeCloudAgent") env.wakeStatus = "received";
      if (input.action === "testCloudAgent") {
        env.status = "verified";
        env.grants[0].status = "verified";
      }
      if (input.action === "setWorkerInstruction") {
        if (input.applyToAllWorkers)
          data.agents.forEach((agent: any) => {
            agent.applyToAllWorkers = false;
          });
        Object.assign(
          data.agents.find((agent: any) => agent.id === input.agentId),
          {
            instruction: input.instruction,
            applyToAllWorkers: input.applyToAllWorkers,
          },
        );
      }
      if (input.action === "testAgent" && env.id === "remote") {
        env.status = "verified";
        env.grants[0].status = "verified";
      }
      if (input.action === "setInboxDelegation") {
        if (calls.length === 1) throw { code: "unavailable" };
        env.grants[0].inboxDelegation = input.inboxDelegation;
        env.grants[0].approvalRevision++;
      }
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
          inboxThreads: true,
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
  if (fromInbox)
    await page.getByRole("button", { name: "Inbox", exact: true }).click();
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

async function chooseAgent(page: Page, name: string) {
  await button(page, "Connect agent").click();
  await page
    .getByRole("dialog", { name: "Choose an agent" })
    .locator(".agent-row")
    .filter({ hasText: name })
    .getByRole("button", { name: "Connect", exact: true })
    .click();
}
async function more(page: Page, connection: Locator, action: string) {
  await connection.getByRole("button", { name: /More actions/ }).click();
  await page.getByRole("menuitem", { name: action, exact: true }).click();
}

const noPrompts = (page: Page) =>
  page.getByRole("checkbox", { name: /Run without approval prompts/ });

async function chooseWorkerModel(page: Page) {
  const picker = button(page, "Model and reasoning");
  await picker.click();
  await button(page, "Core").click();
  await expect(picker).toContainText("Core");
  await picker.click();
  await page.getByRole("button", { name: /^Effort/ }).click();
  const levels = page.getByRole("group", { name: "Effort" });
  await expect(levels.getByRole("button", { name: "Medium" })).toHaveCount(0);
  await levels.getByRole("button", { name: "High" }).click();
  await expect(picker).toContainText("High");
}

test("MCP registration, project approval and verified pickup enable a worker", async ({
  page,
}) => {
  await setup(page, "mcp");
  await chooseAgent(page, "Other MCP agents");
  const prompt = page.getByText("Setup prompt", { exact: true });
  const copy = button(page, "Copy prompt");
  await expect(copy).toBeVisible();
  await expect(page.getByText("https://example.test/mcp")).toBeVisible();
  await prompt.click();
  await expect(page.getByText("Register a worker through MCP.")).toBeVisible();
  await page.getByLabel("Role", { exact: true }).selectOption("orchestrator");
  await expect(
    page.getByText("Register an orchestrator through MCP."),
  ).toBeVisible();
  await prompt.click();
  await expect(copy).toBeVisible();
  await page.evaluate(() => (window as any).registerWorker());
  await button(page, "Refresh connections").click();
  await expect(page.getByText(/No new connections/)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: /New worker.*Messaging only/ }),
  ).toBeVisible();
  await page.getByRole("button", { name: /Scribe Worker/ }).click();
  await expect(
    page
      .locator(".agent-environment")
      .getByText("Messaging only", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText(/paired Mac/)).toHaveCount(0);
  await button(page, "Access").click();
  await button(page, "Add project").click();
  await expect(page.getByRole("option", { name: "Website" })).toHaveCount(0);
  await page.getByLabel("Project", { exact: true }).selectOption("docs");
  await expect(page.getByText("Allowed work")).toHaveCount(0);
  await button(page, "Add project").click();
  await button(page, "Details").click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Test", exact: true })
    .click();
  await button(page, "Test pickup").click();
  await expect(page.getByText("Available", { exact: true })).toBeVisible();
  const [grant, test] = await actions(page);
  expect(grant).toMatchObject({
    action: "grantAgent",
    environmentId: "remote",
    projectId: "docs",
  });
  expect(grant).not.toHaveProperty("operations");
  expect(test).toMatchObject({
    action: "testAgent",
    environmentId: "remote",
    executorId: grant.executorId,
  });
});

test("one optional instruction per worker can apply to all and be cleared", async ({
  page,
}) => {
  await setup(page, "mcp");
  const heading = page.getByText("Custom instruction", { exact: true });
  await expect(heading).toHaveCount(1);
  await heading.click();
  const field = page.getByRole("textbox", { name: "Custom instruction" });
  const all = page.getByRole("checkbox", { name: "Apply to all workers" });
  await expect(button(page, "Save")).toBeInViewport({ ratio: 1 });
  await field.fill("Use bullet points.");
  await button(page, "Save").click();
  await expect(button(page, "Save")).toBeDisabled();
  await page.getByRole("button", { name: /Scribe Worker/ }).click();
  await heading.click();
  await expect(field).toHaveValue("");
  await field.fill("  Keep it short.  ");
  await all.check();
  await button(page, "Save").click();
  await expect(field).toHaveValue("Keep it short.");
  await page.getByRole("button", { name: /Codex/ }).click();
  await heading.click();
  await expect(field).toHaveValue("Use bullet points.");
  await expect(page.getByText(/Scribe’s instruction applies/)).toBeVisible();
  await all.check();
  await expect(page.getByText(/Saving replaces Scribe/)).toBeVisible();
  await all.uncheck();
  await page.getByRole("button", { name: /Scribe Worker/ }).click();
  await heading.click();
  await field.fill("");
  await button(page, "Save").click();
  await expect(all).not.toBeChecked();
  const inputs = await actions(page);
  expect(inputs).toMatchObject([
    {
      action: "setWorkerInstruction",
      agentId: "agent",
      instruction: "Use bullet points.",
      applyToAllWorkers: false,
    },
    {
      action: "setWorkerInstruction",
      agentId: "scribe",
      instruction: "Keep it short.",
      applyToAllWorkers: true,
    },
    {
      action: "setWorkerInstruction",
      agentId: "scribe",
      instruction: "",
      applyToAllWorkers: false,
    },
  ]);
  expect(inputs[0]).not.toHaveProperty("environmentId");
});

test("a verified orchestrator still needs explicit Inbox delegation", async ({
  page,
}) => {
  await setup(page, "mcp");
  await page.getByRole("button", { name: /Lead Orchestrator/ }).click();
  await expect(
    page
      .locator(".agent-environment")
      .getByText("Messaging only", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Custom instruction")).toHaveCount(0);
  await button(page, "Access").click();
  const delegate = page.getByRole("checkbox", { name: "Delegate Inbox tasks" });
  await expect(delegate).not.toBeChecked();
  await delegate.click();
  await expect(page.getByText(/confirm the change/)).toBeVisible();
  await expect(delegate).not.toBeChecked();
  await delegate.click();
  await expect(delegate).toBeChecked();
  await delegate.click();
  await expect(page.getByText(/cancels active tasks/)).toBeVisible();
  const [first, retry] = await actions(page);
  expect(first).toMatchObject({
    action: "setInboxDelegation",
    environmentId: "leader",
    executorId: "lead-grant",
    approvalRevision: 3,
    inboxDelegation: true,
  });
  expect(retry).toEqual(first);
  await button(page, "Keep on").click();
  await expect(delegate).toBeChecked();
  await delegate.click();
  await button(page, "Turn off").click();
  await expect(delegate).not.toBeChecked();
  expect((await actions(page))[2]).toMatchObject({
    action: "setInboxDelegation",
    approvalRevision: 4,
    inboxDelegation: false,
  });
});

test("My Agents closes and reopens over Inbox after switching agents", async ({
  page,
}) => {
  const settings = await setup(page, "populated", true);
  const inbox = button(page, "Inbox");
  const directory = settings.getByRole("navigation", { name: "Choose agent" });

  for (const name of [/Grokbot/, /Claude Code/, /Codex/]) {
    const agent = directory.getByRole("button", { name });
    await agent.click();
    await expect(agent).toHaveAttribute("aria-expanded", "true");
  }
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
  await expect(inbox).toHaveAttribute("aria-current", "page");

  await openSettings(page, "My Agents");
  await settings.getByRole("button", { name: "Profile", exact: true }).click();
  await expect(
    settings.getByRole("heading", { name: "Profile" }),
  ).toBeVisible();
  await page.mouse.click(12, 400);
  await expect(settings).toHaveCount(0);
  await expect(inbox).toHaveAttribute("aria-current", "page");
});

test("My Agents keeps the Settings frame, navigation and theme during setup", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "light" });
  await setup(page);
  const settings = await openSettings(page, "Devices");
  const frame = await settings.boundingBox();
  const sidebar = settings.getByRole("navigation", {
    name: "Settings sections",
  });
  const agents = sidebar.getByRole("button", { name: "My Agents" });
  await agents.click();
  const heading = settings.getByRole("heading", {
    name: /My Agents/,
    level: 2,
  });
  await expect(heading).toBeVisible();
  expect(await settings.boundingBox()).toEqual(frame);
  await expect(agents).toHaveAttribute("aria-current", "page");
  await expect(heading).toBeFocused();
  const directory = settings.getByRole("navigation", { name: "Choose agent" });
  const local = settings.getByRole("region", { name: "Studio Mac" });
  const list = await directory.boundingBox();
  const card = await local.boundingBox();
  expect(list!.x).toBeLessThan(card!.x);
  expect(card!.x + card!.width).toBeLessThanOrEqual(list!.x + list!.width);
  const theme = await settings.evaluate(
    (el) => getComputedStyle(el).colorScheme,
  );
  await expect(directory).toHaveCSS("color-scheme", theme);
  await local.getByRole("button", { name: "Access", exact: true }).click();
  const access = page.getByRole("dialog", {
    name: "Project access",
    exact: true,
  });
  await expect(access).toHaveCSS("color-scheme", theme);
  await page.keyboard.press("Escape");
  await expect(access).toBeHidden();
  const connect = button(page, "Connect agent");
  const trigger = await connect.boundingBox();
  await connect.click();
  const chooser = page.getByRole("dialog", { name: "Choose an agent" });
  await expect(chooser).toBeVisible();
  await expect(chooser).toHaveCSS("color-scheme", theme);
  await page.keyboard.press("Escape");
  await expect(connect).toBeFocused();
  expect(await connect.boundingBox()).toEqual(trigger);
  expect((await directory.boundingBox())?.y).toBe(list?.y);
  expect(await settings.boundingBox()).toEqual(frame);
  await sidebar.getByRole("button", { name: "Devices" }).click();
  await expect(
    settings.getByRole("heading", { name: "Devices" }),
  ).toBeFocused();
  expect(await settings.boundingBox()).toEqual(frame);
});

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
  await chooseAgent(page, "Codex");
  await expect(page.getByRole("radio", { name: /This Mac/ })).toBeChecked();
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
test("only the paired worker can change its local settings without reconnecting", async ({
  page,
}) => {
  await setup(page, "mcp");
  const picker = button(page, "Model and reasoning");
  const prompts = noPrompts(page);
  const cloud = page.getByRole("region", { name: "Web workspace" });
  await expect(cloud).toBeVisible();
  await expect(cloud.getByRole("checkbox")).toHaveCount(0);
  await expect(prompts).not.toBeChecked();
  await prompts.click();
  await expect(prompts).toBeChecked();
  await chooseWorkerModel(page);
  await prompts.click();
  await expect(prompts).not.toBeChecked();
  await expect(picker).toContainText("High");

  await page.getByRole("button", { name: /Claude Code/ }).click();
  await expect(prompts).toHaveCount(0);
  await expect(picker).toHaveCount(0);
  await page.getByRole("button", { name: /Codex/ }).click();
  await expect(prompts).not.toBeChecked();
  await expect(picker).toContainText("High");
  await picker.click();
  await button(page, "Quick").click();
  await expect(picker).toContainText("Quick");
  await expect(picker).not.toContainText("High");
  await picker.click();
  await expect(button(page, "Core")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Effort/ })).toHaveCount(0);

  const changes = await actions(page);
  for (const change of changes)
    expect(change).toMatchObject({
      action: "setLocalWorkerSettings",
      environmentId: "studio",
      confirmed: true,
    });
  expect(changes.map((change) => change.localSettings)).toEqual([
    { runWithoutApprovalPrompts: true },
    { model: "core", effort: "" },
    { model: "core", effort: "high" },
    { runWithoutApprovalPrompts: false },
    { model: "quick", effort: "" },
  ]);
});

test("Expired GitHub access does not offer a project reauthorization", async ({
  page,
}) => {
  const settings = await setup(page, "githubExpired");
  const cloud = settings.getByRole("region", { name: "Web workspace" });
  await cloud.getByRole("button", { name: "Access", exact: true }).click();
  await expect(
    page.getByText("Reconnect GitHub to use this repository."),
  ).toBeVisible();
  await button(page, "Details").click();
  await expect(button(page, "Revoke")).toBeVisible();
  await expect(button(page, "Reauthorize")).toHaveCount(0);
  expect(await actions(page)).toEqual([]);
});

test("Separate cloud sign-in and pause leave the local environment alone", async ({
  page,
}) => {
  const settings = await setup(page);
  const cloud = settings.getByRole("region", { name: "Web workspace" });
  await expect(cloud.getByText("Needs test")).toBeVisible();
  await more(page, cloud, "Test");
  await button(page, "Verify Inbox access").click();
  await expect(page.getByText("Inbox access verified")).toBeVisible();
  await page.keyboard.press("Escape");
  await more(page, cloud, "Pause");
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
  await button(page, "Access").click();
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
  const card = settings.getByRole("region", { name: "Studio Mac" });
  await expect(card.getByText("Check requested")).toBeVisible();
  await more(page, card, "Test");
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
  await more(
    page,
    settings.getByRole("region", { name: "Studio Mac" }),
    "Test",
  );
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
    .getByRole("button", { name: "Access", exact: true })
    .click();
  await button(page, "Approve folder").click();
  await page.getByLabel("Project folder").selectOption({ index: 1 });
  await expect(page.getByRole("switch", { name: "Testing" })).toBeDisabled();
  await button(page, "Approve folder").click();
  await expect(
    page.getByRole("dialog", { name: "Project access", exact: true }),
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
  const list = settings.getByRole("navigation", { name: "Choose agent" });
  await expect(list).toBeVisible();
  await expect(list.locator(".agent-summary")).toHaveCount(3);
  await expect(list.locator(".agent-summary[aria-expanded=true]")).toHaveCount(
    1,
  );
  const card = settings.getByRole("region", { name: /LongLong/ });
  expect(await card.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  );
  await page.setViewportSize({ width: 390, height: 740 });
  for (const element of [list, card]) {
    expect(
      await element.evaluate(
        (el) =>
          el.scrollWidth <= el.clientWidth &&
          el.getBoundingClientRect().right <= window.innerWidth,
      ),
    ).toBe(true);
  }
  await card.getByRole("button", { name: "Access", exact: true }).click();
  const details = button(page, "Details");
  await details.first().click();
  await expect(
    page.getByText("Implementation, Testing", { exact: true }),
  ).toBeVisible();
  await details.last().click();
  await expect(page.getByText("Testing", { exact: true })).toBeVisible();
});
test("One paste, local delegation and a matching unattended bridge pickup", async ({
  page,
}) => {
  await setup(page, "empty");
  await expect(page.getByText("No agents connected.")).toBeVisible();
  await chooseAgent(page, "Grokbot");
  await expect(button(page, "Copy prompt")).toBeVisible();
  await button(page, "Preview in Grokbot").click();
  await expect(page.getByText(/Couldn’t open Grokbot/)).toBeVisible();
  await button(page, "Continue in Thencee").click();
  await page.getByLabel("Dedicated connection").selectOption("connection");
  await page.getByRole("checkbox", { name: "Website" }).check();
  await page.getByRole("checkbox", { name: /Local agents/ }).check();
  await expect(button(page, "Allow access")).toBeDisabled();
  await page.getByRole("checkbox", { name: /I limited/ }).check();
  await button(page, "Allow access").click();
  await page.getByRole("radio", { name: /Local bridge/ }).check();
  await button(page, "Set up local bridge").click();
  await page
    .locator(".agent-form")
    .getByLabel("Webhook URL")
    .fill("https://example.invalid/routine");
  await page.locator(".agent-form").getByLabel("Webhook key").fill("test-only");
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
test("local setup stores opt-in and model once without adding a second runner", async ({
  page,
}) => {
  await setup(page, "empty");
  await chooseAgent(page, "Codex");
  await button(page, "Continue").click();
  await expect(noPrompts(page)).not.toBeChecked();
  await noPrompts(page).check();
  await chooseWorkerModel(page);
  await button(page, "Authorize").click();
  await button(page, "Check sign-in").click();
  await button(page, "Allow local runs").click();
  await button(page, "Choose access").click();
  await page.getByRole("checkbox", { name: "Website" }).check();
  await page.getByLabel("Project folder").selectOption({ index: 1 });
  await page.getByRole("checkbox", { name: "Run tests" }).check();
  await button(page, "Review and test").click();
  await button(page, "Run test").click();
  await button(page, "Save connection").click();
  await expect(button(page, "Try in Inbox")).toBeVisible();
  const calls = await actions(page);
  expect(calls.map((v) => v.action)).toEqual([
    "connectAgent",
    "verifyAgent",
    "grantAgent",
  ]);
  expect(calls[0].localSettings).toEqual({
    runWithoutApprovalPrompts: true,
    model: "core",
    effort: "high",
  });
  expect(calls[2]).not.toHaveProperty("localSettings");
});
test("Resume needs explicit authorization, then disconnect leaves other environments alone", async ({
  page,
}) => {
  const dialog = await setup(page);
  const card = dialog.getByRole("region", { name: "Studio Mac" });
  await more(page, card, "Pause");
  await button(page, "Pause access").click();
  await more(page, card, "Resume");
  expect((await actions(page)).map((v) => v.action)).toEqual(["pauseAgent"]);
  await button(page, "Reauthorize").click();
  await expect(
    page.getByRole("dialog", { name: "Project access", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await more(page, card, "Disconnect");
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

test("A new cloud connection is found on refresh without losing the trigger", async ({
  page,
}) => {
  await setup(page, "unconnected");
  await chooseAgent(page, "Claude Code");
  await page.getByRole("radio", { name: /Cloud/ }).check();
  await button(page, "Continue").click();
  await expect(page.getByText(/Turn on “Inbox only”/)).toBeVisible();
  const trigger = page.getByLabel("Routine ID");
  await trigger.fill(
    "https://example.test/v1/claude_code/routines/trig_example/fire",
  );
  await expect(
    page.getByText("Paste the API trigger URL or its trig_ ID.", {
      exact: true,
    }),
  ).toBeVisible();
  await trigger.fill("trig_test");
  await expect(button(page, "Choose access")).toBeDisabled();
  await page.evaluate(() => (window as any).connectWorker());
  await button(page, "Refresh connections").click();
  await expect(page.getByLabel("Thencee connection")).toHaveValue(
    "link-claude",
  );
  await expect(trigger).toHaveValue("trig_test");
  await button(page, "Choose access").click();
  await expect(
    page.getByRole("checkbox", { name: "Allow Inbox tasks" }),
  ).not.toBeChecked();
  expect(await actions(page)).toHaveLength(0);
});

test("An existing cloud worker can add a second cloud environment directly", async ({
  page,
}) => {
  const settings = await setup(page, "cloudOnly");
  await settings
    .getByRole("button", { name: "Add environment" })
    .first()
    .click();
  await page.getByRole("radio", { name: /Cloud/ }).check();
  await button(page, "Continue").click();
  await expect(page.getByText("Connect via MCP")).toBeVisible();
  expect(await actions(page)).toHaveLength(0);
});

for (const provider of ["codex", "claude"]) {
  test(
    "Direct cloud setup, project verification and no desktop fallback for " +
      provider,
    async ({ page }) => {
      const codex = provider === "codex";
      await setup(page, "empty");
      await chooseAgent(page, codex ? "Codex" : "Claude Code");
      await page.getByRole("radio", { name: /Cloud/ }).check();
      await button(page, "Continue").click();
      await expect(noPrompts(page)).toHaveCount(0);
      await expect(page.getByText("Connect via MCP")).toBeVisible();
      await page.getByText("Connection instructions").click();
      await expect(button(page, "Refresh connections")).toBeVisible();
      await page.getByText("Connection instructions").click();
      await expect(page.getByLabel("Thencee connection")).toHaveValue(
        "link-" + provider,
      );
      const id = page.getByLabel(codex ? "Environment ID" : "Routine ID");
      await id.fill("invalid id");
      await expect(button(page, "Choose access")).toBeDisabled();
      await id.fill(
        codex
          ? "  env_test~workspace "
          : " https://api.anthropic.com/v1/claude_code/routines/trig_example/fire ",
      );
      await expect(id).toHaveValue(
        codex ? "env_test~workspace" : "trig_example",
      );
      await button(page, "Choose access").click();
      const project = page.getByRole("combobox", {
        name: "Project",
        exact: true,
      });
      await expect(project.locator("option")).toHaveCount(2);
      await expect(project).toHaveValue("one");
      await expect(page.getByLabel("GitHub repository")).toHaveCount(0);
      if (!codex)
        await page
          .getByLabel("Routine trigger token")
          .fill("sk-ant-oat01-fixture");
      await expect(button(page, "Connect")).toBeDisabled();
      await page.getByRole("checkbox", { name: "Allow Inbox tasks" }).check();
      await button(page, "Connect").click();
      const verify = button(page, "Verify Inbox access");
      if (codex) {
        await expect(verify).toBeDisabled();
        await button(page, "Test wake").click();
      }
      await verify.click();
      await expect(page.getByText("Inbox access verified")).toContainText(
        "Connect an orchestrator for this project",
      );
      await button(page, "Done").click();
      const calls = await actions(page);
      expect(calls.map((c) => c.action)).toEqual([
        "connectCloudAgent",
        ...(codex ? ["probeCloudAgent"] : []),
        "testCloudAgent",
      ]);
      expect(calls[0]).toMatchObject({
        provider,
        connectionId: "link-" + provider,
        confirmed: true,
        projectId: "one",
      });
      expect(calls[0]).not.toHaveProperty("localSettings");
      expect(calls[0]).not.toHaveProperty("sourceId");
      expect(calls.at(-1)).toMatchObject({
        executorId: calls[0].executorId,
        approvalRevision: 3,
      });
      for (const call of calls.slice(1)) expect(call).not.toHaveProperty("key");
    },
  );
}
test("Agent menu and setup keep keyboard focus and unsaved text", async ({
  page,
}) => {
  const settings = await setup(page, "mcp");
  const local = settings.getByRole("region", { name: "Studio Mac" });
  const menu = local.getByRole("button", {
    name: "More actions for Studio Mac",
  });
  await menu.focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("menuitem", { name: "Disconnect" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toBeFocused();
  await more(page, local, "Connection details");
  await expect(page.getByText(/Keep this Mac online/)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toBeFocused();
  const heading = page.getByText("Custom instruction", { exact: true });
  const field = page.getByRole("textbox", { name: "Custom instruction" });
  await heading.click();
  await field.fill("Draft only");
  const width = (node: Element) => node.getBoundingClientRect().width;
  expect(await field.evaluate(width)).toBeGreaterThan(
    (await local.evaluate(width)) * 0.8,
  );
  await settings.getByRole("button", { name: /Scribe Worker/ }).click();
  await expect(settings.getByText("2 environments · Needs test")).toBeVisible();
  await settings.getByRole("button", { name: /Codex Worker/ }).click();
  await heading.click();
  await expect(field).toHaveValue("Draft only");
  expect(await actions(page)).toEqual([]);
});
