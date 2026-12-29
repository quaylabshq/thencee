import { expect, test, type Page } from "./support/test.js";
import { settingsFixture, openSettings } from "./fixtures/settings.js";

async function setup(
  page: Page,
  mode:
    | "empty"
    | "populated"
    | "denied"
    | "legacy"
    | "approval"
    | "varied"
    | "requested"
    | "switched" = "populated",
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
          status: "verified",
        },
      ],
    };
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
      agentVersion: mode === "legacy" ? undefined : 1,
      projects: [
        { id: "one", name: "Website" },
        { id: "docs", name: "Documentation" },
      ],
      connections: [
        {
          id: "connection",
          name: "Dedicated",
          agentEligible: true,
          projectIds: ["one"],
        },
      ],
      routineConnections: [],
      localEnvironments: [{ id: "studio" }, { id: "cloud" }],
      agents:
        mode === "empty"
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
    host.invoke = async (command: string, args: any = {}) => {
      if (command !== "inbox_command") return original(command, args);
      if (args.action === "agents") return structuredClone(data);
      if (args.action === "probeAgent")
        return {
          installed: true,
          signedIn: true,
          supported: true,
          operations: ["review"],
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
          online: true,
          status: "verified",
        });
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
test("Connect once, then confirm a folder and narrow permissions", async ({
  page,
}) => {
  await setup(page, "empty");
  await button(page, "Connect agent").click();
  await page.getByLabel("Environment name").fill("Studio Mac");
  const connect = button(page, "Connect environment");
  await expect(connect).toBeDisabled();
  await button(page, "Check sign-in").click();
  await connect.click();
  await button(page, "Add project").click();
  await page
    .getByRole("combobox", { name: "Project", exact: true })
    .selectOption("one");
  await page.getByLabel("Project folder").selectOption({ index: 1 });
  await expect(button(page, "Grant access")).toBeDisabled();
  await page.getByRole("switch", { name: "Testing" }).click();
  await button(page, "Grant access").click();
  await expect(page.getByText("Available · Testing")).toBeVisible();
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
  await button(page, "Manage access").click();
  await button(page, "Add project").click();
  await page
    .getByRole("combobox", { name: "Project", exact: true })
    .selectOption("one");
  await expect(page.getByRole("switch")).toHaveCount(0);
  await button(page, "Add project").click();
  await expect(button(page, "Copy routine instructions")).toBeVisible();
  expect((await actions(page))[0]).toMatchObject({
    action: "grantAgent",
    environmentId: "coord",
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
