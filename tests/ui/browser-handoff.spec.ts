import { test, expect, type Page } from "./support/test.js";
import { AxeBuilder } from "@axe-core/playwright";
import type { ProjectResource } from "../../apps/mac/src/types.js";
import {
  resourceLibraryFixture,
  type LibraryWindow,
} from "./fixtures/resource-library.js";
import { openLibrary } from "./support/library.js";

interface HandoffControls {
  candidatesError?: string;
  createBehavior?:
    | "ok"
    | "unconfirmed"
    | "unexpected-link"
    | "rate-limit"
    | "invalid-request"
    | "bad-payload-object"
    | "conflict"
    | "secret"
    | "outdated-service"
    | "consumer";
  createAttempts: number;
  createdInputs: Record<string, unknown>[];
  memories: {
    id: string;
    version: string;
    slug: string;
    title: string;
    scope: "local" | "shared";
    preselected: boolean;
    byteSize: number;
    redactionCount: number;
    sourceLabel?: string;
  }[];
  skills: {
    id: string;
    version: string;
    title: string;
    scope: "local" | "shared";
    preselected?: boolean;
  }[];
}

type HandoffWindow = LibraryWindow & {
  handoffControls: HandoffControls;
  __TAURI_INTERNALS__: {
    invoke: (
      command: string,
      args?: Record<string, unknown>,
    ) => Promise<unknown>;
  };
};

const VALID_TOKEN = "b".repeat(64);
const VALID_URL = `https://dashboard.example/handoff/${VALID_TOKEN}`;
const HANDOFF_ID = "33333333-3333-4333-8333-333333333333";
const PROJECT_URL = `https://dashboard.example/handoff/${HANDOFF_ID}`;
const CONSUMER_HANDOFF =
  "You’re a consumer in this project. You can share an unlisted link, but not add a handoff to the project.";

async function handoffFixture(
  page: Page,
  options: {
    browserHandoffs?: boolean;
    emptyLocal?: boolean;
    online?: boolean;
    browserHandoffSkills?: boolean;
    browserHandoffProjects?: boolean;
    extraMemories?: number;
    skillCount?: number;
    antigravitySession?: boolean;
    knowledgeRole?: "contributor" | "consumer";
  } = {},
) {
  await resourceLibraryFixture(page, {
    browserHandoffs: options.browserHandoffs ?? true,
    emptyLocal: options.emptyLocal,
    online: options.online,
    browserHandoffSkills: options.browserHandoffSkills,
    browserHandoffProjects: options.browserHandoffProjects,
    piSession: true,
    antigravitySession: options.antigravitySession,
    knowledgeRole: options.knowledgeRole,
  });
  await page.evaluate(
    ({
      extraMemories,
      skillCount,
      validUrl,
      handoffId,
      projectUrl,
      consumerMessage,
    }) => {
      const host = window as unknown as HandoffWindow;
      const memories = [
        {
          id: "mem-root",
          version: "root-version",
          slug: "project-guide",
          title: "Project guide",
          scope: "shared" as const,
          preselected: true,
          byteSize: 1840,
          redactionCount: 0,
          sourceLabel: "example/desktop",
        },
        {
          id: "mem-notes",
          version: "notes-version",
          slug: "auth-migration-notes",
          title:
            "Long project memory title that should stay on a single horizontal row and truncate with an ellipsis cleanly",
          scope: "local" as const,
          preselected: false,
          byteSize: 4210,
          redactionCount: 2,
          sourceLabel: "example/website",
        },
        ...Array.from({ length: extraMemories }, (_, index) => ({
          id: `mem-extra-${index}`,
          version: `version-${index}`,
          slug: `extra-memory-${index}`,
          title: `Extra project memory ${index + 1}`,
          scope: index % 2 === 0 ? ("shared" as const) : ("local" as const),
          preselected: false,
          byteSize: 1024 * (index + 1),
          redactionCount: 0,
        })),
      ];
      const controls: HandoffControls = {
        createBehavior: "ok",
        createAttempts: 0,
        createdInputs: [],
        memories,
        skills: Array.from({ length: skillCount }, (_, index) => ({
          id: `skill-${index}`,
          version: `skill-version-${index}`,
          title:
            index === 0
              ? "Webhook delivery debugging and troubleshooting across rollout environments"
              : `Release checklist ${index}`,
          scope: index % 2 === 0 ? "local" : "shared",
          preselected: index === 0,
        })),
      };
      host.handoffControls = controls;

      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async (text: string) => {
            document.documentElement.dataset.copiedHandoff = text;
          },
        },
      });

      const original = host.__TAURI_INTERNALS__.invoke;
      host.__TAURI_INTERNALS__.invoke = async (command, args = {}) => {
        if (command === "handoff_candidates") {
          host.library.calls.push({ command, args });
          if (controls.candidatesError) {
            const msg = controls.candidatesError;
            controls.candidatesError = undefined;
            throw new Error(msg);
          }
          const antigravity = args.sessionId === "session-agy";
          return {
            session: {
              id: args.sessionId,
              title:
                args.sessionId === "session-local"
                  ? "Private session notes"
                  : args.sessionId === "session-pi"
                    ? "Private Pi session"
                    : antigravity
                      ? "Fixture conversation"
                      : "My shared session",
              source:
                args.sessionId === "session-pi"
                  ? "pi"
                  : antigravity
                    ? "antigravity"
                    : "codex",
              messageCount: antigravity ? 2 : 12,
              toolCallCount: antigravity ? 0 : 4,
            },
            sessionSnapshot: {
              snapshotHash: "candidate-hash",
              title: "Reviewed session",
            },
            memories: controls.memories,
            ...(args.includeSkills === true && { skills: controls.skills }),
          };
        }
        if (command === "open_web_link") {
          host.library.calls.push({ command, args });
          return;
        }
        if (command === "create_handoff") {
          host.library.calls.push({ command, args });
          const input = args.input as Record<string, unknown>;
          controls.createdInputs.push(structuredClone(input));
          controls.createAttempts += 1;
          if (controls.createBehavior === "unconfirmed") {
            controls.createBehavior = "ok";
            throw "Your Thencee service didn’t confirm this handoff. Try again to get its link.";
          }
          if (controls.createBehavior === "unexpected-link") {
            controls.createBehavior = "ok";
            throw "The Thencee service returned an unexpected handoff link. Nothing was opened.";
          }
          if (controls.createBehavior === "rate-limit") {
            controls.createBehavior = "ok";
            throw "You reached the hourly limit for new handoffs. Try again later.";
          }
          if (controls.createBehavior === "invalid-request") {
            controls.createBehavior = "ok";
            throw "Invalid request";
          }
          if (controls.createBehavior === "bad-payload-object") {
            controls.createBehavior = "ok";
            throw { message: "400: Bad payload" };
          }
          if (controls.createBehavior === "conflict") {
            controls.createBehavior = "ok";
            throw "This request ID was already used for a different handoff";
          }
          if (controls.createBehavior === "outdated-service") {
            controls.createBehavior = "ok";
            throw {
              kind: "general",
              message:
                "This Thencee service doesn’t support browser handoffs from Antigravity sessions yet. Update the service and try again.",
              preserveRequestId: false,
            };
          }
          if (controls.createBehavior === "consumer") {
            controls.createBehavior = "ok";
            // The native command maps a 403 with code knowledge_role_consumer,
            // and the refusal is final.
            throw {
              kind: "general",
              message: consumerMessage,
              preserveRequestId: false,
            };
          }
          if (controls.createBehavior === "secret") {
            controls.createBehavior = "ok";
            throw "HANDOFF_SECRET: Thencee found a secret it couldn’t remove from this handoff, so nothing was sent.";
          }
          const memoryIds = (input.memoryIds as string[]) ?? [];
          return {
            id: handoffId,
            url: input.projectId ? projectUrl : validUrl,
            createdAt: "2026-11-28T00:00:00Z",
            expiresAt: "2026-12-05T00:00:00Z",
            requestId: input.requestId,
            redactionCount: memoryIds.includes("mem-notes") ? 2 : 0,
            messageCount: 12,
            toolCallCount: input.includeToolCalls ? 4 : 0,
            memoryCount: memoryIds.length,
            skillCount: Object.keys(input.skillVersions ?? {}).length,
          };
        }
        return original(command, args);
      };
    },
    {
      extraMemories: options.extraMemories ?? 0,
      skillCount: options.skillCount ?? 2,
      validUrl: VALID_URL,
      handoffId: HANDOFF_ID,
      projectUrl: PROJECT_URL,
      consumerMessage: CONSUMER_HANDOFF,
    },
  );
}

async function openSessions(page: Page) {
  await openLibrary(page, "Sessions");
  await expect(page.getByRole("table")).toBeVisible();
}

function sessionRow(page: Page, name: string) {
  return page
    .getByRole("table")
    .locator("tbody tr")
    .filter({ has: page.getByRole("button", { name, exact: true }) });
}

async function openHandoffFromRow(page: Page, name: string) {
  await sessionRow(page, name).click({
    button: "right",
    position: { x: 8, y: 8 },
  });
  await page
    .getByRole("menuitem", { name: "Share handoff link…", exact: true })
    .click();
}

test("a changed Codex conversation can be reviewed and handed off before sync", async ({
  page,
}) => {
  test.slow();
  await handoffFixture(page, { emptyLocal: true, online: true });
  await page.evaluate(() => {
    const host = window as unknown as HandoffWindow;
    const original = host.__TAURI_INTERNALS__.invoke;
    let synced = false;
    host.__TAURI_INTERNALS__.invoke = async (command, args = {}) => {
      const snapshotHash = `conversation-${host.library.tail}`;
      if (command === "sync_now") synced = true;
      if (command === "snapshot" && synced) {
        const workspace = (await original(command, args)) as {
          resources: ProjectResource[];
        };
        return {
          ...workspace,
          resources: workspace.resources.map((resource) =>
            resource.resourceId === "session-own"
              ? {
                  ...resource,
                  revision: resource.revision + 1,
                  files: resource.files.map((file) => ({
                    ...file,
                    hash: snapshotHash,
                  })),
                }
              : resource,
          ),
        };
      }
      if (command === "session_messages" && args.id === "session-own") {
        return {
          ...((await original(command, args)) as object),
          sessionSnapshot: { snapshotHash },
        };
      }
      if (
        command === "handoff_candidates" &&
        args.sessionId === "session-own"
      ) {
        const selection = args.sessionSnapshot as
          { snapshotHash: string } | undefined;
        if (selection?.snapshotHash !== snapshotHash) {
          throw new Error(
            "The session or a selected memory changed. Reopen the handoff to review it again.",
          );
        }
        return {
          ...((await original(command, args)) as object),
          sessionSnapshot: { snapshotHash, title: "My shared session" },
        };
      }
      return original(command, args);
    };
  });
  await openSessions(page);
  const openSession = () =>
    page
      .getByRole("button", { name: "My shared session", exact: true })
      .click();
  const openHandoff = async () => {
    await page
      .getByRole("button", { name: "Choose how to open session" })
      .click();
    await page
      .getByRole("menuitem", { name: "Share handoff link…", exact: true })
      .click();
    return page.getByRole("dialog", { name: "Share handoff link" });
  };

  const conversation = page.getByLabel("Conversation", { exact: true });
  const appendTurn = () =>
    page.evaluate(() => {
      (window as unknown as HandoffWindow).library.tail += 1;
    });
  const reopenSession = async () => {
    await page
      .getByRole("button", { name: "Back to Sessions", exact: true })
      .click();
    await openSession();
  };
  const expectStaleHandoff = async () => {
    const handoff = await openHandoff();
    await expect(handoff.getByRole("alert")).toHaveText(
      /This session changed\s*Reopen the session to review it/,
    );
    await expect(
      handoff.getByRole("button", { name: "Create link" }),
    ).toHaveCount(0);
    await page.keyboard.press("Escape");
  };
  const shareReviewedTurn = async (turn: number) => {
    await expect(conversation).toContainText(
      `Private session conversation ${turn}`,
    );
    const handoff = await openHandoff();
    await handoff.getByRole("button", { name: "Everyone" }).click();
    await handoff.getByRole("button", { name: "Create link" }).click();
    await expect(
      page.getByRole("dialog", { name: "Handoff link ready" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
  };

  await openSession();
  await expect(conversation).toContainText("Private session conversation 0");

  await test.step("a running session requires review after it writes another turn", async () => {
    await appendTurn();
    await expectStaleHandoff();
    await reopenSession();
    await shareReviewedTurn(1);
    await appendTurn();
  });

  await test.step("a stopped session can be reviewed and shared before syncing", async () => {
    await expectStaleHandoff();
    await reopenSession();
    await shareReviewedTurn(2);
  });

  expect(
    await page.evaluate(() => {
      const host = window as unknown as HandoffWindow;
      return {
        syncCalls: host.library.calls.filter(
          ({ command }) => command === "sync_now",
        ).length,
        snapshots: host.handoffControls.createdInputs.map(
          ({ sessionSnapshot }) =>
            (sessionSnapshot as { snapshotHash: string }).snapshotHash,
        ),
      };
    }),
  ).toEqual({
    syncCalls: 0,
    snapshots: ["conversation-1", "conversation-2"],
  });

  await test.step("the conversation can still be handed off after sync", async () => {
    await page.locator(".workspace-header .sync-status").click();
    await page.getByRole("button", { name: "Sync now", exact: true }).click();
    await page.keyboard.press("Escape");
    await expect(
      page
        .getByRole("region", { name: "Session info" })
        .getByRole("definition")
        .filter({ hasText: /^4$/ }),
    ).toHaveText("4");
    await shareReviewedTurn(2);
  });
});

test("starts with the team and creates a members-only project handoff", async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 640 });
  await handoffFixture(page, { browserHandoffProjects: true });
  await openSessions(page);
  await openHandoffFromRow(page, "Private session notes");
  const dialog = page.getByRole("dialog", { name: "Share handoff link" });
  const restrict = dialog.getByRole("button", { name: "Team" });
  await expect(restrict).toHaveAttribute("aria-pressed", "true");
  const anyone = dialog.getByRole("button", { name: "Everyone" });
  const create = dialog.getByRole("button", { name: "Create link" });
  await expect(anyone).toHaveAttribute("aria-pressed", "false");
  await expect(create).toBeEnabled();
  await expect(dialog.getByText("Expires 7 days")).toBeVisible();
  await anyone.press("Space");
  await expect(anyone).toHaveAttribute("aria-pressed", "true");
  await restrict.press("Space");
  await expect(restrict).toHaveAttribute("aria-pressed", "true");
  await expect(restrict).toHaveAccessibleDescription(
    "Members of Library, after they sign in",
  );
  await create.click();
  const receipt = page.getByRole("dialog", { name: "Handoff link ready" });
  await expect(receipt.getByLabel("Handoff link")).toHaveValue(PROJECT_URL);
  await expect(
    receipt.getByText("Save this link. You won’t see it again."),
  ).toHaveCount(0);
  await expect(receipt.getByText("Team", { exact: true })).toBeVisible();
  const inputs = await page.evaluate(
    () => (window as unknown as HandoffWindow).handoffControls.createdInputs,
  );
  expect(inputs).toEqual([
    expect.objectContaining({
      projectId: "project",
      memoryIds: ["mem-root"],
      memoryVersions: { "mem-root": "root-version" },
      includeToolCalls: false,
    }),
  ]);
  expect(inputs[0]).not.toHaveProperty("skillVersions");
});

test("a consumer shares an unlisted handoff link and can’t restrict it to the project", async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 640 });
  await handoffFixture(page, {
    browserHandoffProjects: true,
    knowledgeRole: "consumer",
  });
  await openSessions(page);
  await openHandoffFromRow(page, "Private session notes");
  const dialog = page.getByRole("dialog", { name: "Share handoff link" });
  const restrict = dialog.getByRole("button", { name: "Team" });
  await expect(restrict).toBeDisabled();
  await expect(restrict).toHaveAttribute("aria-pressed", "false");
  await expect(restrict).toHaveAccessibleDescription(CONSUMER_HANDOFF);
  await expect(dialog.getByText("View-only role")).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "Create link" }),
  ).toBeDisabled();
  await dialog.getByRole("button", { name: "Everyone" }).click();
  await dialog.getByRole("button", { name: "Create link" }).click();
  const receipt = page.getByRole("dialog", { name: "Handoff link ready" });
  await expect(receipt.getByLabel("Handoff link")).toHaveValue(VALID_URL);
  const inputs = await page.evaluate(
    () => (window as unknown as HandoffWindow).handoffControls.createdInputs,
  );
  expect(inputs).toHaveLength(1);
  expect(inputs[0]).not.toHaveProperty("projectId");
});

test("a refused project handoff stays blocked until the sender explicitly chooses an unlisted link", async ({
  page,
}) => {
  await handoffFixture(page, {
    browserHandoffProjects: true,
    knowledgeRole: "contributor",
  });
  await openSessions(page);
  await openHandoffFromRow(page, "Private session notes");
  const dialog = page.getByRole("dialog", { name: "Share handoff link" });
  const restrict = dialog.getByRole("button", { name: "Team" });
  await expect(restrict).toHaveAttribute("aria-pressed", "true");
  await page.evaluate(() => {
    (window as unknown as HandoffWindow).handoffControls.createBehavior =
      "consumer";
  });
  await dialog.getByRole("button", { name: "Create link" }).click();
  await expect(dialog.getByRole("alert")).toContainText("View-only role");
  await expect(dialog.getByRole("alert")).toContainText(CONSUMER_HANDOFF);
  await expect(dialog.getByRole("alert")).toBeFocused();
  await expect(restrict).toHaveAttribute("aria-pressed", "false");
  await expect(restrict).toBeDisabled();
  await expect(restrict).toHaveAccessibleDescription(CONSUMER_HANDOFF);
  await expect(dialog.getByRole("button", { name: "Try again" })).toHaveCount(
    0,
  );
  await expect(
    dialog.getByRole("button", { name: "Create link" }),
  ).toBeDisabled();
  await expect(
    dialog.getByRole("button", { name: "Everyone" }),
  ).toHaveAttribute("aria-pressed", "false");
  expect(
    await page.evaluate(
      () => (window as unknown as HandoffWindow).handoffControls.createAttempts,
    ),
  ).toBe(1);
  await dialog.getByRole("button", { name: "Everyone" }).press("Space");
  await dialog.getByRole("button", { name: "Create link" }).click();
  const receipt = page.getByRole("dialog", { name: "Handoff link ready" });
  await expect(receipt.getByLabel("Handoff link")).toHaveValue(VALID_URL);
  const inputs = await page.evaluate(
    () => (window as unknown as HandoffWindow).handoffControls.createdInputs,
  );
  expect(inputs.map((input) => input.projectId ?? null)).toEqual([
    "project",
    null,
  ]);
  expect(inputs[0].requestId).not.toBe(inputs[1].requestId);
});

test("hides Share handoff link when capability is absent and for non-session resources", async ({
  page,
}) => {
  await handoffFixture(page, { browserHandoffs: false });
  await openSessions(page);
  await sessionRow(page, "Private session notes").click({
    button: "right",
    position: { x: 8, y: 8 },
  });
  await expect(page.getByRole("menu")).toBeVisible();
  await expect(
    page.getByRole("menuitem", { name: "Share handoff link…", exact: true }),
  ).toHaveCount(0);
  const more = page.getByRole("menuitem", { name: "More actions" });
  if ((await more.count()) > 0) {
    await more.hover();
    await expect(
      page.getByRole("menuitem", { name: "Share handoff link…", exact: true }),
    ).toHaveCount(0);
  }
  await page.keyboard.press("Escape");

  // With capability enabled, Memories still do not show Share handoff link…
  await handoffFixture(page, { browserHandoffs: true });
  await openLibrary(page, "Memories");
  await expect(page.getByRole("table")).toBeVisible();
  await sessionRow(page, "My shared memory").click({
    button: "right",
    position: { x: 8, y: 8 },
  });
  await expect(page.getByRole("menu")).toBeVisible();
  await expect(
    page.getByRole("menuitem", { name: "Share handoff link…", exact: true }),
  ).toHaveCount(0);
});

test("creates and copies a handoff link from Sessions menu and SessionDetail launcher", async ({
  page,
}) => {
  await handoffFixture(page, { browserHandoffSkills: true });
  await openSessions(page);

  // 1. Open from local session row menu -> More actions -> Share handoff link…
  await openHandoffFromRow(page, "Private session notes");

  const dialog = page.getByRole("dialog", { name: "Share handoff link" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Team" })).toHaveCount(0);
  await expect(
    dialog.getByRole("heading", { name: "Private session notes" }),
  ).toBeVisible();
  await expect(dialog.getByText("12 messages", { exact: true })).toBeVisible();
  await expect(dialog.getByLabel(/Project guide/)).toBeChecked();
  await expect(
    dialog.getByLabel(/Long project memory title/),
  ).not.toBeChecked();
  await expect(
    dialog.getByRole("switch", { name: "Include tool calls" }),
  ).not.toBeChecked();

  await dialog.getByLabel(/Project guide/).uncheck();
  await dialog.getByLabel(/Long project memory title/).check();
  await expect(
    dialog.getByRole("button", { name: "Memories 1" }),
  ).toBeVisible();

  await dialog.getByRole("button", { name: "Skills 1" }).click();
  const projectSkills = dialog.getByRole("region", {
    name: "Project skills",
    exact: true,
  });
  const debuggingSkill = projectSkills.getByRole("checkbox", {
    name: /Webhook delivery debugging/,
  });
  const releaseSkill = projectSkills.getByRole("checkbox", {
    name: /Release checklist/,
  });
  await expect(debuggingSkill).toBeChecked();
  await expect(releaseSkill).not.toBeChecked();
  await projectSkills.getByRole("button", { name: "Clear all" }).press("Space");
  await expect(debuggingSkill).not.toBeChecked();
  await projectSkills
    .getByRole("button", { name: "Select all" })
    .press("Space");
  await expect(debuggingSkill).toBeChecked();
  await expect(releaseSkill).toBeChecked();
  await projectSkills.getByRole("button", { name: "Clear all" }).press("Space");
  await expect(debuggingSkill).not.toBeChecked();
  await debuggingSkill.check();
  await expect(dialog.getByRole("button", { name: "Skills 1" })).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "Create link" }),
  ).toBeDisabled();
  await dialog.getByRole("button", { name: "Everyone" }).click();
  await dialog.getByRole("button", { name: "Create link" }).click();

  const readyDialog = page.getByRole("dialog", { name: "Handoff link ready" });
  const linkInput = readyDialog.getByRole("textbox", { name: "Handoff link" });
  const copyButton = readyDialog.getByRole("button", { name: "Copied" });
  await expect(linkInput).toHaveValue(VALID_URL);
  await expect(copyButton).toBeFocused();
  const [created] = await page.evaluate(
    () => (window as unknown as HandoffWindow).handoffControls.createdInputs,
  );
  expect(created.memoryIds).toEqual(["mem-notes"]);
  expect(created.memoryVersions).toEqual({ "mem-notes": "notes-version" });
  expect(created.skillVersions).toEqual({ "skill-0": "skill-version-0" });
  await expect(readyDialog.getByRole("status")).toHaveText("Link copied.");
  await expect(page.locator("html")).toHaveAttribute(
    "data-copied-handoff",
    VALID_URL,
  );
  await expect(
    readyDialog.getByText("Save this link. You won’t see it again."),
  ).toBeVisible();
  await expect(readyDialog.getByText("2 redacted")).toBeVisible();
  await readyDialog.getByRole("button", { name: "Preview in browser" }).click();
  expect(
    await page.evaluate(
      () =>
        (window as unknown as HandoffWindow).library.calls
          .filter((call) => call.command === "open_web_link")
          .at(-1)?.args,
    ),
  ).toEqual({ url: VALID_URL });
  await readyDialog.getByRole("button", { name: "Done" }).click();
  await expect(readyDialog).toBeHidden();
  await expect(
    sessionRow(page, "Private session notes").getByRole("button", {
      name: "Private session notes",
      exact: true,
    }),
  ).toBeFocused();

  // 2. Open via keyboard from SessionDetail menus & restore focus to the opener trigger on Escape
  await sessionRow(page, "Private Pi session")
    .getByRole("button", { name: "Private Pi session", exact: true })
    .click();

  const detailTrigger = page.getByRole("button", {
    name: "More resource actions",
    exact: true,
  });
  await detailTrigger.focus();
  await page.keyboard.press("Enter");
  const detailMenu = page.getByRole("menu", {
    name: "More resource actions",
    exact: true,
  });
  await expect(detailMenu).toBeVisible();
  expect(
    await detailMenu.locator(':scope > [role="menuitem"]').count(),
  ).toBeLessThanOrEqual(8);
  await detailMenu
    .getByRole("menuitem", { name: "More actions", exact: true })
    .press("ArrowRight");
  const detailShareItem = page
    .getByRole("menu", { name: "More actions", exact: true })
    .getByRole("menuitem", { name: "Share handoff link…", exact: true });
  await expect(detailShareItem).toBeVisible();
  await detailShareItem.press("Enter");
  await expect(
    page.getByRole("dialog", { name: "Share handoff link" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("dialog", { name: "Share handoff link" }),
  ).toBeHidden();
  await expect(detailTrigger).toBeFocused();

  const launcherTrigger = page.getByRole("button", {
    name: "Choose how to open session",
    exact: true,
  });
  await launcherTrigger.focus();
  await page.keyboard.press("Enter");
  const launcherMenu = page.getByRole("menu", {
    name: "Open session",
    exact: true,
  });
  const launcherShareItem = launcherMenu.getByRole("menuitem", {
    name: "Share handoff link…",
    exact: true,
  });
  await expect(launcherShareItem).toBeVisible();
  await launcherShareItem.focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("dialog", { name: "Share handoff link" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("dialog", { name: "Share handoff link" }),
  ).toBeHidden();
  await expect(launcherTrigger).toBeFocused();
});

test("preserves requestId on retryable/unconfirmed failures and clears on terminal outcomes", async ({
  page,
}) => {
  await handoffFixture(page, { browserHandoffs: true });
  await openSessions(page);

  await openHandoffFromRow(page, "My shared session");
  const dialog = page.getByRole("dialog", { name: "Share handoff link" });
  await dialog.getByRole("button", { name: "Everyone" }).click();
  await expect(dialog.getByLabel(/Project guide/)).toBeChecked();

  for (const [behavior, expectedAlert] of [
    ["unconfirmed", "didn’t confirm"],
    ["unexpected-link", "unexpected handoff link"],
    ["rate-limit", "hourly limit"],
  ] as const) {
    await page.evaluate((nextBehavior) => {
      (window as unknown as HandoffWindow).handoffControls.createBehavior =
        nextBehavior;
    }, behavior);
    const buttonName = behavior === "unconfirmed" ? "Create link" : "Try again";
    await dialog.getByRole("button", { name: buttonName }).click();
    await expect(dialog.getByRole("alert")).toContainText(expectedAlert);
  }

  // Final retry succeeds with the exact same requestId
  await dialog.getByRole("button", { name: "Try again" }).click();
  await expect(
    page.getByRole("dialog", { name: "Handoff link ready" }),
  ).toBeVisible();

  const retryIds = await page.evaluate(() =>
    (window as unknown as HandoffWindow).handoffControls.createdInputs.map(
      (input) => input.requestId,
    ),
  );
  expect(retryIds).toHaveLength(4);
  expect(new Set(retryIds).size).toBe(1);

  await page.getByRole("button", { name: "Done" }).click();

  // Terminal 400 (stripped & object), 409 conflict & secret errors mint fresh requestIds on subsequent tries
  await openHandoffFromRow(page, "My shared session");
  await expect(dialog).toBeVisible();

  await page.evaluate(() => {
    (window as unknown as HandoffWindow).handoffControls.createBehavior =
      "invalid-request";
  });
  await dialog.getByRole("button", { name: "Everyone" }).click();
  await dialog.getByLabel(/Long project memory title/).check();
  await dialog.getByRole("button", { name: "Create link" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Invalid request");

  await page.evaluate(() => {
    (window as unknown as HandoffWindow).handoffControls.createBehavior =
      "bad-payload-object";
  });
  await dialog.getByRole("button", { name: "Try again" }).click();
  const badPayloadAlert = dialog.getByRole("alert");
  await expect(badPayloadAlert).toContainText("400: Bad payload");
  await expect(badPayloadAlert).not.toContainText("[object Object]");

  await page.evaluate(() => {
    (window as unknown as HandoffWindow).handoffControls.createBehavior =
      "conflict";
  });
  await dialog.getByRole("button", { name: "Try again" }).click();
  await expect(dialog.getByRole("alert")).toContainText(
    "already used for a different handoff",
  );

  await page.evaluate(() => {
    (window as unknown as HandoffWindow).handoffControls.createBehavior =
      "secret";
  });
  await dialog.getByRole("button", { name: "Try again" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Secret found");

  // Uncheck memory -> fresh requestId & succeeds
  await dialog.getByLabel(/Long project memory title/).uncheck();
  await dialog.getByRole("button", { name: "Create link" }).click();
  await expect(
    page.getByRole("dialog", { name: "Handoff link ready" }),
  ).toBeVisible();

  const allIds = await page.evaluate(() =>
    (window as unknown as HandoffWindow).handoffControls.createdInputs.map(
      (input) => input.requestId,
    ),
  );
  expect(allIds).toHaveLength(9);
  expect(allIds[5]).not.toBe(allIds[4]);
  expect(allIds[6]).not.toBe(allIds[5]);
  expect(allIds[7]).not.toBe(allIds[6]);
  expect(allIds[8]).not.toBe(allIds[7]);
});

for (const viewport of [
  { width: 1160, height: 800 },
  { width: 900, height: 640 },
]) {
  test(`handoff modal fits cleanly with single-line attachment rows, stable geometry, visible alerts, and zero axe violations at ${viewport.width}x${viewport.height}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await handoffFixture(page, {
      browserHandoffSkills: true,
      extraMemories: 8,
      skillCount: 8,
    });
    await openSessions(page);
    await openHandoffFromRow(page, "Private session notes");

    const dialog = page.getByRole("dialog", { name: "Share handoff link" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText("12 messages")).toBeVisible();

    const box = (await dialog.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
    expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
    expect([box.width, box.height]).toEqual([440, 442]);
    const expectSameFrame = async () => {
      expect(await page.getByRole("dialog").boundingBox()).toEqual(box);
      expect(
        await page
          .getByRole("dialog")
          .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      ).toBe(true);
    };
    const expectNoViolations = async () => {
      const audit = await new AxeBuilder({ page })
        .include('[role="dialog"]')
        .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
        .analyze();
      expect(audit.violations).toEqual([]);
    };

    for (const [tab, count] of [
      ["Memories 1", 10],
      ["Skills 1", 8],
    ] as const) {
      await dialog.getByRole("button", { name: tab }).click();
      const list = await dialog
        .getByRole("group", { name: /to attach$/ })
        .evaluate((el) => ({
          overflowsX: el.scrollWidth > el.clientWidth + 1,
          heights: Array.from(
            el.children,
            (row) => row.getBoundingClientRect().height,
          ),
        }));
      expect(list).toEqual({
        overflowsX: false,
        heights: Array.from({ length: count }, () => 36),
      });
      await expectSameFrame();
    }
    await expectNoViolations();

    // Errors take the expiry's place, so nothing moves and choices stay.
    await dialog.getByRole("button", { name: "Memories 1" }).click();
    await dialog.getByLabel(/Project guide/).check();
    await dialog.getByRole("button", { name: "Everyone" }).click();
    for (const [behavior, label] of [
      ["unconfirmed", "Link not confirmed"],
      ["secret", "Secret found"],
    ] as const) {
      await page.evaluate((next) => {
        (window as unknown as HandoffWindow).handoffControls.createBehavior =
          next;
      }, behavior);
      await dialog
        .getByRole("button", { name: /^(Create link|Try again)$/ })
        .click();
      await expect(dialog.getByRole("alert")).toContainText(label);
      await expect(dialog.getByRole("alert")).toBeInViewport({ ratio: 1 });
      await expect(dialog.getByLabel(/Project guide/)).toBeChecked();
      await expectSameFrame();
      await expectNoViolations();
    }

    await dialog.getByRole("button", { name: "Try again" }).click();
    await expect(
      page.getByRole("dialog", { name: "Handoff link ready" }),
    ).toBeVisible();
    await expectSameFrame();
    await expectNoViolations();
  });

  test(`hands off an Antigravity conversation once the service stores it at ${viewport.width}x${viewport.height}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await handoffFixture(page, { antigravitySession: true });
    await openSessions(page);
    await openHandoffFromRow(page, "Fixture conversation");

    const dialog = page.getByRole("dialog", { name: "Share handoff link" });
    await expect(dialog.getByText("2 messages", { exact: true })).toBeVisible();
    await expect(dialog.getByRole("switch")).toHaveCount(0);
    const axe = await new AxeBuilder({ page })
      .include('[role="dialog"]')
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(axe.violations).toEqual([]);

    await page.evaluate(() => {
      (window as unknown as HandoffWindow).handoffControls.createBehavior =
        "outdated-service";
    });
    await dialog.getByRole("button", { name: "Everyone" }).click();
    await dialog.getByRole("button", { name: "Create link" }).click();
    const alert = dialog.getByRole("alert");
    await expect(alert).toContainText("Update your service");
    await expect(alert).toContainText(
      "This Thencee service doesn’t support browser handoffs from Antigravity sessions yet. Update the service and try again.",
    );
    await expect(alert).toBeInViewport();
    await dialog.getByRole("button", { name: "Try again" }).click();
    await expect(
      page.getByRole("dialog", { name: "Handoff link ready" }),
    ).toBeVisible();
    const ids = await page.evaluate(() =>
      (window as unknown as HandoffWindow).handoffControls.createdInputs.map(
        (input) => input.requestId,
      ),
    );
    expect(ids).toHaveLength(2);
    expect(ids[1]).not.toBe(ids[0]);
  });
}

test("selects at most 50 memories and sends the reviewed versions", async ({
  page,
}) => {
  await handoffFixture(page, { extraMemories: 49 });
  await openSessions(page);
  await openHandoffFromRow(page, "Private session notes");
  const dialog = page.getByRole("dialog", { name: "Share handoff link" });
  await expect(dialog.getByRole("button", { name: "Skills" })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Clear all" }).click();
  await dialog.getByRole("button", { name: "Select up to 50" }).click();
  await expect(dialog.getByText("50/50")).toBeVisible();
  await expect(dialog.getByRole("checkbox").last()).toBeDisabled();
  await dialog.getByRole("button", { name: "Everyone" }).click();
  await dialog.getByRole("button", { name: "Create link" }).click();
  await expect(
    page.getByRole("dialog", { name: "Handoff link ready" }),
  ).toBeVisible();
  const [input] = await page.evaluate(
    () => (window as unknown as HandoffWindow).handoffControls.createdInputs,
  );
  expect(input.memoryIds).toHaveLength(50);
  expect(input).not.toHaveProperty("skillVersions");
  expect(
    Object.keys(input.memoryVersions as Record<string, string>),
  ).toHaveLength(50);
  expect(input.sessionSnapshot).toEqual({
    snapshotHash: "candidate-hash",
    title: "Reviewed session",
  });
});

test("revokes a new link in one click without moving the dialog", async ({
  page,
}) => {
  await handoffFixture(page);
  await page.evaluate(() => {
    const host = window as unknown as HandoffWindow;
    const original = host.__TAURI_INTERNALS__.invoke;
    let refused = false;
    host.__TAURI_INTERNALS__.invoke = async (command, args = {}) => {
      if (command !== "revoke_handoff") return original(command, args);
      host.library.calls.push({ command, args });
      if (!refused) {
        refused = true;
        throw "Couldn’t reach your Thencee service. Reconnect and try again.";
      }
      return { id: args.id, revoked: true };
    };
  });
  await openSessions(page);
  await openHandoffFromRow(page, "Private session notes");
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Everyone" }).click();
  await dialog.getByRole("button", { name: "Create link" }).click();
  await expect(dialog.getByLabel("Handoff link")).toHaveValue(VALID_URL);
  const box = await dialog.boundingBox();
  await dialog.getByRole("button", { name: "Revoke" }).click();
  await expect(dialog.getByRole("alert")).toContainText(
    "Couldn’t revoke the link.",
  );
  await dialog.getByRole("button", { name: "Revoke" }).click();
  await expect(dialog.getByText("Link revoked", { exact: true })).toBeVisible();
  await expect(dialog.getByLabel("Handoff link")).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Done" })).toBeFocused();
  expect(await dialog.boundingBox()).toEqual(box);
});
