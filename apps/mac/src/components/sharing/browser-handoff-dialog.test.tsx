// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import React from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import type { ProjectResource, Snapshot } from "../../types.js";
import {
  BrowserHandoffDialog,
  type CreateHandoffReceipt,
  type HandoffCandidates,
} from "./browser-handoff-dialog.js";
import {
  ResourceItemMenu,
  ResourceMenuProvider,
} from "../library/resource-menu.js";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  isTauri: () => true,
  Channel: class {},
}));

const sessionResource = {
  resourceId: "11111111-1111-4111-8111-111111111111",
  projectId: "project-1",
  sourceId: "source-1",
  kind: "session",
  source: "claude",
  logicalPath: "claude/session-1",
  title: "Investigate flaky webhook retries",
  files: [{ path: "session.jsonl", hash: "h1", size: 2048, executable: false }],
  deleted: false,
  hash: "h1",
  revision: 0,
  local: true,
  owner: "alice",
  updatedBy: "alice",
  updatedAt: "2026-11-20T12:00:00Z",
} as ProjectResource;

const validToken = "a".repeat(64);
const validUrl = `https://dashboard.example/handoff/${validToken}`;

const defaultCandidates: HandoffCandidates = {
  sessionSnapshot: {
    snapshotHash: "reviewed-hash",
    title: sessionResource.title,
  },
  session: {
    id: sessionResource.resourceId,
    title: "Investigate flaky webhook retries",
    source: "claude",
    messageCount: 14,
    toolCallCount: 6,
  },
  memories: [
    {
      id: "mem-1",
      version: "root-version",
      slug: "claude-md",
      title: "CLAUDE.md",
      scope: "shared",
      preselected: true,
      byteSize: 2400,
      redactionCount: 0,
    },
    {
      id: "mem-2",
      version: "notes-version",
      slug: "webhook-notes",
      title: "Webhook retry architecture notes",
      scope: "local",
      preselected: false,
      byteSize: 4800,
      redactionCount: 2,
    },
  ],
};

const defaultReceipt = (
  requestId: string,
  overrides: Partial<CreateHandoffReceipt> = {},
): CreateHandoffReceipt => ({
  id: "22222222-2222-4222-8222-222222222222",
  url: validUrl,
  createdAt: "2026-11-28T00:00:00Z",
  expiresAt: "2026-12-05T00:00:00Z",
  requestId,
  redactionCount: 3,
  messageCount: 14,
  toolCallCount: 0,
  memoryCount: 1,
  ...overrides,
});

const projectSkills = [
  {
    id: "skill-a",
    version: "webhooks-version",
    title: "Webhook debugging",
    scope: "local",
    preselected: true,
  },
  {
    id: "skill-b",
    version: "delivery-version",
    title: "Delivery checks",
    scope: "shared",
    preselected: false,
  },
] satisfies NonNullable<HandoffCandidates["skills"]>;

beforeEach(() => {
  vi.mocked(invoke).mockReset();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: vi.fn().mockResolvedValue(undefined),
    },
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function chooseUnlisted() {
  fireEvent.click(screen.getByRole("button", { name: "Everyone" }));
}

test("loads preselected memories, toggles bulk actions, and copies the new link", async () => {
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "handoff_candidates") return defaultCandidates;
    if (command === "create_handoff") {
      const input = (args as { input: Record<string, unknown> }).input;
      return defaultReceipt(String(input.requestId), {
        toolCallCount: input.includeToolCalls ? 6 : 0,
        memoryCount: (input.memoryIds as string[]).length,
      });
    }
    return {};
  });

  render(
    <BrowserHandoffDialog
      resource={sessionResource}
      accountId="alice"
      serviceOrigin="https://api.example"
      linkOrigin="https://dashboard.example"
      stale={false}
      onClose={vi.fn()}
    />,
  );

  expect(screen.getByText("Loading handoff options…")).toBeTruthy();

  const claudeBox = (await screen.findByLabelText(
    /CLAUDE\.md/,
  )) as HTMLInputElement;
  const webhookBox = screen.getByLabelText(
    /Webhook retry architecture notes/,
  ) as HTMLInputElement;
  expect(
    screen.getByRole<HTMLButtonElement>("button", {
      name: "Create link",
    }).disabled,
  ).toBe(true);
  expect(claudeBox.checked).toBe(true);
  expect(webhookBox.checked).toBe(false);
  expect(screen.getByRole("button", { name: "Memories 1" })).toBeTruthy();
  expect(screen.getByText("14 messages")).toBeTruthy();
  expect(screen.getByText("2 redacted")).toBeTruthy();

  const toolSwitch = screen.getByRole("switch", {
    name: "Include tool calls",
  }) as HTMLInputElement;
  expect(toolSwitch.checked).toBe(false);

  // Clear the default, select all, then clear all and choose only Webhook notes.
  fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
  expect(claudeBox.checked).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Select all" }));
  expect(claudeBox.checked).toBe(true);
  expect(webhookBox.checked).toBe(true);
  expect(screen.getByRole("button", { name: "Memories 2" })).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
  expect(claudeBox.checked).toBe(false);
  expect(webhookBox.checked).toBe(false);
  expect(screen.getByRole("button", { name: "Memories" })).toBeTruthy();

  fireEvent.click(webhookBox);
  fireEvent.click(toolSwitch);
  chooseUnlisted();
  fireEvent.click(screen.getByRole("button", { name: "Create link" }));

  const urlField = (await screen.findByLabelText(
    "Handoff link",
  )) as HTMLInputElement;
  expect(urlField.value).toBe(validUrl);

  // The link is on the clipboard without another click.
  const copyBtn = await screen.findByRole("button", { name: "Copied" });
  expect(document.activeElement).toBe(copyBtn);
  expect(navigator.clipboard.writeText).toHaveBeenCalledWith(validUrl);
  expect(screen.getByRole("status").textContent).toBe("Link copied.");
  expect(
    screen.getByText("Save this link. You won’t see it again."),
  ).toBeTruthy();
  const contents = within(screen.getByLabelText("Handoff contents"));
  expect(contents.getByText("2 redacted")).toBeTruthy();
  expect(contents.getByText("6")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Preview in browser" }));
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("open_web_link", { url: validUrl }),
  );

  const createCall = vi
    .mocked(invoke)
    .mock.calls.find(([command]) => command === "create_handoff");
  expect(createCall?.[1]).toEqual({
    input: {
      sessionId: sessionResource.resourceId,
      memoryIds: ["mem-2"],
      memoryVersions: { "mem-2": "notes-version" },
      sessionSnapshot: defaultCandidates.sessionSnapshot,
      handoffNote: null,
      includeToolCalls: true,
      requestId: expect.stringMatching(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
      ),
      accountId: "alice",
      serviceOrigin: "https://api.example",
    },
  });
});

test("reuses exact requestId on UNCONFIRMED retry and mints a fresh requestId after selection changes", async () => {
  const seenRequestIds: string[] = [];
  let attempt = 0;
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "handoff_candidates") return defaultCandidates;
    if (command === "create_handoff") {
      const input = (args as { input: Record<string, unknown> }).input;
      seenRequestIds.push(String(input.requestId));
      attempt += 1;
      if (attempt <= 2) {
        throw new Error(
          "Your Thencee service didn’t confirm this handoff. Try again to get its link.",
        );
      }
      return defaultReceipt(String(input.requestId));
    }
    return {};
  });

  render(
    <BrowserHandoffDialog
      resource={sessionResource}
      accountId="alice"
      serviceOrigin="https://api.example"
      linkOrigin="https://dashboard.example"
      stale={false}
      onClose={vi.fn()}
    />,
  );

  await screen.findByLabelText(/CLAUDE\.md/);

  // First attempt fails with UNCONFIRMED
  chooseUnlisted();
  fireEvent.click(screen.getByRole("button", { name: "Create link" }));
  await screen.findByRole("alert");
  expect(screen.getByRole("alert").textContent).toContain("didn’t confirm");

  // Retry with unchanged selection MUST reuse exact requestId
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(seenRequestIds).toHaveLength(2));
  expect(seenRequestIds[1]).toBe(seenRequestIds[0]);

  // Change selection -> MUST mint a fresh requestId
  fireEvent.click(screen.getByLabelText(/Webhook retry architecture notes/));
  fireEvent.click(screen.getByRole("button", { name: "Create link" }));
  await screen.findByLabelText("Handoff link");
  expect(seenRequestIds).toHaveLength(3);
  expect(seenRequestIds[2]).not.toBe(seenRequestIds[0]);
});

test("shares preselected memory and skill versions and creates a new request after deselection", async () => {
  const createInputs: Record<string, unknown>[] = [];
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "handoff_candidates")
      return { ...defaultCandidates, skills: projectSkills };
    if (command === "create_handoff") {
      const input = (args as { input: Record<string, unknown> }).input;
      createInputs.push(input);
      if (createInputs.length === 1)
        throw {
          message: "Your Thencee service didn’t confirm this handoff.",
          preserveRequestId: true,
        };
      return defaultReceipt(String(input.requestId), {
        memoryCount: 0,
        skillCount: 0,
      });
    }
    return {};
  });
  render(
    <BrowserHandoffDialog
      resource={sessionResource}
      accountId="alice"
      serviceOrigin="https://api.example"
      linkOrigin="https://dashboard.example"
      supportsSkills
      stale={false}
      onClose={vi.fn()}
    />,
  );

  const memory = await screen.findByLabelText<HTMLInputElement>(/CLAUDE\.md/);
  expect(memory.checked).toBe(true);
  expect(
    screen.getByLabelText<HTMLInputElement>(/Webhook retry architecture notes/)
      .checked,
  ).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Skills 1" }));
  const skills = within(screen.getByRole("region", { name: "Project skills" }));
  const debugging = skills.getByRole<HTMLInputElement>("checkbox", {
    name: "Webhook debugging",
  });
  const delivery = skills.getByRole<HTMLInputElement>("checkbox", {
    name: "Delivery checks",
  });
  expect(debugging.checked).toBe(true);
  expect(delivery.checked).toBe(false);
  expect(invoke).toHaveBeenCalledWith(
    "handoff_candidates",
    expect.objectContaining({ includeSkills: true }),
  );
  chooseUnlisted();
  fireEvent.click(screen.getByRole("button", { name: "Create link" }));
  await screen.findByText("Link not confirmed");
  expect(createInputs[0].memoryIds).toEqual(["mem-1"]);
  expect(createInputs[0].memoryVersions).toEqual({ "mem-1": "root-version" });
  expect(createInputs[0].skillVersions).toEqual({
    "skill-a": "webhooks-version",
  });

  fireEvent.click(debugging);
  expect(debugging.checked).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Memories 1" }));
  fireEvent.click(screen.getByLabelText(/CLAUDE\.md/));
  fireEvent.click(screen.getByRole("button", { name: "Skills" }));
  expect(
    skills
      .getAllByRole<HTMLInputElement>("checkbox")
      .every((choice) => !choice.checked),
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Create link" }));
  await screen.findByRole("dialog", { name: "Handoff link ready" });
  expect(screen.getByText("Skills").parentElement?.textContent).toBe(
    "SkillsNone",
  );
  expect(createInputs[1]).not.toHaveProperty("skillVersions");
  expect(createInputs[1].memoryIds).toEqual([]);
  expect(createInputs[1].memoryVersions).toEqual({});
  expect(createInputs[1].requestId).not.toBe(createInputs[0].requestId);
});

test("lets the sender distinguish same-named skills by source", async () => {
  vi.mocked(invoke).mockResolvedValue({
    ...defaultCandidates,
    skills: projectSkills.map(
      ({ preselected: _preselected, ...skill }, index) => ({
        ...skill,
        title: "Release guide",
        scope: "shared",
        sourceLabel: index === 0 ? "Desktop" : "example/api",
      }),
    ),
  });
  render(
    <BrowserHandoffDialog
      resource={sessionResource}
      accountId="alice"
      serviceOrigin="https://api.example"
      linkOrigin="https://dashboard.example"
      supportsSkills
      stale={false}
      onClose={vi.fn()}
    />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Skills" }));
  const source = screen.getByRole<HTMLInputElement>("checkbox", {
    name: /Release guide, Desktop/,
  });
  fireEvent.click(source);
  expect(source.checked).toBe(true);
  expect(
    screen.getByRole<HTMLInputElement>("checkbox", {
      name: /Release guide, example\/api/,
    }).checked,
  ).toBe(false);
});

test("asks for a new review when a selected skill changes", async () => {
  const changed =
    "The session or a selected memory or skill changed. Reopen the handoff to review it again.";
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === "handoff_candidates")
      return { ...defaultCandidates, skills: projectSkills };
    if (command === "create_handoff") throw new Error(changed);
    return {};
  });
  render(
    <BrowserHandoffDialog
      resource={sessionResource}
      accountId="alice"
      serviceOrigin="https://api.example"
      linkOrigin="https://dashboard.example"
      supportsSkills
      stale={false}
      onClose={vi.fn()}
    />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Skills 1" }));
  expect(
    screen.getByLabelText<HTMLInputElement>(/Webhook debugging/).checked,
  ).toBe(true);
  chooseUnlisted();
  fireEvent.click(screen.getByRole("button", { name: "Create link" }));
  await screen.findByText("This session changed");
  expect(
    screen.queryByRole("button", { name: /Try again|Create link/ }),
  ).toBeNull();
});

test("renders distinct secret-blocked alert for HANDOFF_SECRET errors", async () => {
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === "handoff_candidates") return defaultCandidates;
    if (command === "create_handoff") {
      throw "HANDOFF_SECRET: Thencee found a secret it couldn’t remove from this handoff, so nothing was sent.";
    }
    return {};
  });

  render(
    <BrowserHandoffDialog
      resource={sessionResource}
      accountId="alice"
      serviceOrigin="https://api.example"
      linkOrigin="https://dashboard.example"
      stale={false}
      onClose={vi.fn()}
    />,
  );

  await screen.findByLabelText(/CLAUDE\.md/);
  chooseUnlisted();
  fireEvent.click(screen.getByRole("button", { name: "Create link" }));

  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("Secret found");
  expect(alert.textContent).toContain("nothing was sent");
  expect(alert.textContent).not.toContain("HANDOFF_SECRET:");
});

test("handles an empty handoff after retrying the load", async () => {
  let loadAttempts = 0;
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === "handoff_candidates") {
      loadAttempts += 1;
      if (loadAttempts === 1) throw new Error("Could not read local session.");
      return {
        session: {
          id: sessionResource.resourceId,
          title: "Empty session",
          source: "pi",
          messageCount: 0,
          toolCallCount: 0,
        },
        sessionSnapshot: defaultCandidates.sessionSnapshot,
        memories: [],
        skills: [],
      } satisfies HandoffCandidates;
    }
    return {};
  });

  render(
    <BrowserHandoffDialog
      resource={sessionResource}
      accountId="alice"
      serviceOrigin="https://api.example"
      linkOrigin="https://dashboard.example"
      supportsSkills
      stale={false}
      onClose={vi.fn()}
    />,
  );

  expect((await screen.findByRole("alert")).textContent).toContain(
    "Could not read local session.",
  );
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));

  expect(await screen.findByText("No messages to share")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Create link" })).toBeNull();
  expect(screen.getAllByRole("button", { name: "Close" })).toHaveLength(2);
});

test("hands off an OpenCode session without offering tool calls", async () => {
  const outdated =
    "This Thencee service doesn’t support browser handoffs from OpenCode sessions yet. Update the service and try again.";
  const seenRequestIds: string[] = [];
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "handoff_candidates")
      return {
        ...defaultCandidates,
        session: {
          ...defaultCandidates.session,
          source: "opencode",
          messageCount: 2,
          toolCallCount: 0,
        },
      } satisfies HandoffCandidates;
    if (command === "create_handoff") {
      const input = (args as { input: { requestId: string } }).input;
      seenRequestIds.push(input.requestId);
      if (seenRequestIds.length === 1)
        throw { kind: "general", message: outdated, preserveRequestId: false };
      if (seenRequestIds.length === 2)
        throw {
          kind: "secret",
          message:
            "This handoff still contains a recognized secret. Nothing was shared.",
          preserveRequestId: false,
        };
      return defaultReceipt(input.requestId, { messageCount: 2 });
    }
    return {};
  });

  render(
    <BrowserHandoffDialog
      resource={{ ...sessionResource, kind: "session", source: "opencode" }}
      accountId="alice"
      serviceOrigin="https://api.example"
      linkOrigin="https://dashboard.example"
      stale={false}
      onClose={vi.fn()}
    />,
  );

  await screen.findByText("2 messages");
  expect(screen.queryByRole("switch")).toBeNull();

  chooseUnlisted();
  fireEvent.click(screen.getByRole("button", { name: "Create link" }));
  expect((await screen.findByRole("alert")).textContent).toContain(outdated);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByText("Secret found");
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByLabelText("Handoff link");
  expect(seenRequestIds).toHaveLength(3);
  expect(new Set(seenRequestIds).size).toBe(3);
});

test("rejects malformed receipt URLs and handles clipboard copy failure gracefully", async () => {
  let callCount = 0;
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "handoff_candidates") return defaultCandidates;
    if (command === "create_handoff") {
      callCount += 1;
      const requestId = String(
        (args as { input: { requestId: string } }).input.requestId,
      );
      if (callCount === 1) {
        return defaultReceipt(requestId, {
          url: `https://evil.example/handoff/${validToken}`,
        });
      }
      return defaultReceipt(requestId, { url: validUrl });
    }
    return {};
  });

  vi.mocked(navigator.clipboard.writeText).mockRejectedValueOnce(
    new Error("Denied"),
  );

  render(
    <BrowserHandoffDialog
      resource={sessionResource}
      accountId="alice"
      serviceOrigin="https://api.example"
      linkOrigin="https://dashboard.example"
      stale={false}
      onClose={vi.fn()}
    />,
  );

  await screen.findByLabelText(/CLAUDE\.md/);
  chooseUnlisted();
  fireEvent.click(screen.getByRole("button", { name: "Create link" }));

  expect((await screen.findByRole("alert")).textContent).toContain(
    "unexpected handoff link",
  );

  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByLabelText("Handoff link");

  expect((await screen.findByRole("alert")).textContent).toContain(
    "Couldn’t copy the link.",
  );
  fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
  await screen.findByRole("button", { name: "Copied" });
  expect(screen.queryByRole("alert")).toBeNull();
});

test.each([
  { id: "another", name: "Another project" },
  { id: "project-1", name: "Library", knowledgeRole: "consumer" as const },
  undefined,
])(
  "blocks submission when access to the selected project changes to %j",
  async (project) => {
    vi.mocked(invoke).mockResolvedValue(defaultCandidates);
    const props = {
      resource: sessionResource,
      accountId: "alice",
      serviceOrigin: "https://api.example",
      linkOrigin: "https://dashboard.example",
      stale: false,
      onClose: vi.fn(),
    };
    const { rerender } = render(
      <BrowserHandoffDialog
        {...props}
        project={{ id: "project-1", name: "Library" }}
      />,
    );
    const members = await screen.findByRole<HTMLButtonElement>("button", {
      name: "Team",
    });
    const anyone = screen.getByRole<HTMLButtonElement>("button", {
      name: "Everyone",
    });
    const pressed = (option: HTMLElement) =>
      option.getAttribute("aria-pressed") === "true";
    const create = screen.getByRole<HTMLButtonElement>("button", {
      name: "Create link",
    });
    // The team is the starting choice, never a link anyone can open.
    expect(pressed(members)).toBe(true);
    expect(pressed(anyone)).toBe(false);
    expect(create.disabled).toBe(false);
    rerender(<BrowserHandoffDialog {...props} project={project} />);
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(members.disabled).toBe(true);
    expect(pressed(members)).toBe(false);
    expect(pressed(anyone)).toBe(false);
    expect(create.disabled).toBe(true);
    fireEvent.click(create);
    expect(invoke).not.toHaveBeenCalledWith(
      "create_handoff",
      expect.anything(),
    );
    fireEvent.click(anyone);
    expect(create.disabled).toBe(false);
  },
);

test("shows stale alert when account changes mid-dialog", async () => {
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === "handoff_candidates") return defaultCandidates;
    return {};
  });

  const { rerender } = render(
    <BrowserHandoffDialog
      resource={sessionResource}
      accountId="alice"
      serviceOrigin="https://api.example"
      linkOrigin="https://dashboard.example"
      stale={false}
      onClose={vi.fn()}
    />,
  );

  await screen.findByLabelText(/CLAUDE\.md/);

  rerender(
    <BrowserHandoffDialog
      resource={sessionResource}
      accountId="bob"
      serviceOrigin="https://api.example"
      linkOrigin="https://dashboard.example"
      stale={false}
      onClose={vi.fn()}
    />,
  );

  expect((await screen.findByRole("alert")).textContent).toContain(
    "Account or service changed",
  );
  expect(screen.queryByRole("button", { name: "Create link" })).toBeNull();
});

test("ResourceMenuProvider gates Share handoff link on browserHandoffs capability across cloud and self-hosted", async () => {
  const fn = vi.fn();
  const memoryResource = {
    ...sessionResource,
    resourceId: "mem-1",
    kind: "memory",
    title: "Project notes",
  } as ProjectResource;

  const makeState = (
    user: string | null,
    mode: "cloud" | "self-hosted" = "self-hosted",
  ) =>
    ({
      user,
      config: { apiUrl: "https://selfhost.example", mode, syncMinutes: 5 },
      projects: [
        {
          id: "project-1",
          name: "Project",
          role: "owner",
          governed: false,
          sources: [],
        },
      ],
      resources: [sessionResource, memoryResource],
      outbox: [],
      bindings: [],
      sync: { online: true },
    }) as unknown as Snapshot;

  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === "auth_capabilities") {
      return {
        browserHandoffs: 1,
        auth: { browserOrigin: "https://handoffs.selfhost.example" },
      };
    }
    return {};
  });

  const ui = (state: Snapshot) => (
    <ResourceMenuProvider
      resources={[sessionResource, memoryResource]}
      scope="test"
      state={state}
      busy={false}
      act={fn}
      onOpen={fn}
      onReview={fn}
      onOpenRequests={fn}
      onNotice={fn}
      onError={fn}
      onRefresh={fn}
    >
      <ResourceItemMenu resource={sessionResource}>
        {() => <button type="button">Session row</button>}
      </ResourceItemMenu>
      <ResourceItemMenu resource={memoryResource}>
        {() => <button type="button">Memory row</button>}
      </ResourceItemMenu>
    </ResourceMenuProvider>
  );

  const { rerender } = render(ui(makeState("alice", "self-hosted")));

  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("auth_capabilities", {
      apiUrl: "https://selfhost.example",
    }),
  );

  // Open session menu -> should place Share handoff link… inside More actions even when self-hosted and local/unconnected
  fireEvent.contextMenu(screen.getByRole("button", { name: "Session row" }));
  await act(() => new Promise((done) => setTimeout(done)));
  const sessionMenu = screen.getByRole("menu");
  expect(
    within(sessionMenu).queryByRole("menuitem", {
      name: "Share handoff link…",
    }),
  ).toBeNull();
  const more = within(sessionMenu).getByRole("menuitem", {
    name: "More actions",
  });
  fireEvent.keyDown(more, { key: "ArrowRight" });
  const submenu = await screen.findByRole("menu", { name: "More actions" });
  expect(
    within(submenu).getByRole("menuitem", { name: "Share handoff link…" }),
  ).toBeTruthy();
  fireEvent.keyDown(submenu, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

  // Open memory menu -> must NOT include Share handoff link…
  fireEvent.contextMenu(screen.getByRole("button", { name: "Memory row" }));
  await act(() => new Promise((done) => setTimeout(done)));
  const memoryMenu = screen.getByRole("menu");
  expect(
    within(memoryMenu).queryByRole("menuitem", { name: "Share handoff link…" }),
  ).toBeNull();
  expect(
    within(memoryMenu).queryByRole("menuitem", { name: "More actions" }),
  ).toBeNull();
  fireEvent.keyDown(memoryMenu, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

  // Switch account to bob where service does NOT support browserHandoffs
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === "auth_capabilities") return {};
    return {};
  });
  rerender(ui(makeState("bob", "cloud")));
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("auth_capabilities", {
      apiUrl: "https://selfhost.example",
    }),
  );

  fireEvent.contextMenu(screen.getByRole("button", { name: "Session row" }));
  await act(() => new Promise((done) => setTimeout(done)));
  const bobMenu = screen.getByRole("menu");
  expect(
    within(bobMenu).queryByRole("menuitem", { name: "Share handoff link…" }),
  ).toBeNull();
  const bobMore = within(bobMenu).queryByRole("menuitem", {
    name: "More actions",
  });
  if (bobMore) {
    fireEvent.keyDown(bobMore, { key: "ArrowRight" });
    const bobSubmenu = await screen.findByRole("menu", {
      name: "More actions",
    });
    expect(
      within(bobSubmenu).queryByRole("menuitem", {
        name: "Share handoff link…",
      }),
    ).toBeNull();
  }
});

test("reuses requestId if memory is toggled off and back on, but mints fresh requestId after terminal 409 or secret error", async () => {
  const seenRequestIds: string[] = [];
  let attempt = 0;
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "handoff_candidates") return defaultCandidates;
    if (command === "create_handoff") {
      const input = (args as { input: Record<string, unknown> }).input;
      seenRequestIds.push(String(input.requestId));
      attempt += 1;
      if (attempt === 1) {
        throw new Error(
          "Your Thencee service didn’t confirm this handoff. Try again to get its link.",
        );
      }
      if (attempt === 2) {
        throw new Error("409: Request ID already used for another handoff.");
      }
      if (attempt === 3) {
        throw new Error("HANDOFF_SECRET: Secret detected in handoff.");
      }
      return defaultReceipt(String(input.requestId));
    }
    return {};
  });

  render(
    <BrowserHandoffDialog
      resource={sessionResource}
      accountId="alice"
      serviceOrigin="https://api.example"
      linkOrigin="https://dashboard.example"
      stale={false}
      onClose={vi.fn()}
    />,
  );

  const claudeBox = await screen.findByLabelText(/CLAUDE\.md/);

  // Attempt 1 -> UNCONFIRMED
  fireEvent.click(claudeBox);
  chooseUnlisted();
  fireEvent.click(screen.getByRole("button", { name: "Create link" }));
  await screen.findByRole("alert");

  // Toggle CLAUDE.md off and back on -> selection signature matches again, so requestId[1] === requestId[0]
  fireEvent.click(claudeBox);
  fireEvent.click(claudeBox);
  fireEvent.click(screen.getByRole("button", { name: "Create link" }));
  await screen.findByRole("alert");
  expect(seenRequestIds).toHaveLength(2);
  expect(seenRequestIds[1]).toBe(seenRequestIds[0]);

  // Attempt 2 hit terminal 409 -> retrying without editing MUST mint fresh requestId
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByText("Secret found");
  expect(seenRequestIds).toHaveLength(3);
  expect(seenRequestIds[2]).not.toBe(seenRequestIds[1]);

  // Attempt 3 hit HANDOFF_SECRET -> retrying without editing MUST mint fresh requestId
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByLabelText("Handoff link");
  expect(seenRequestIds).toHaveLength(4);
  expect(seenRequestIds[3]).not.toBe(seenRequestIds[2]);
});

test("live session hash or revision updates keep an open handoff dialog active, and in-flight submit still delivers its one-time receipt", async () => {
  const fn = vi.fn();
  let finishCreate: (value: CreateHandoffReceipt) => void = () => {};

  vi.mocked(invoke).mockImplementation((command, args) => {
    if (command === "auth_capabilities") {
      return Promise.resolve({
        browserHandoffs: 1,
        auth: { browserOrigin: "https://dashboard.example" },
      });
    }
    if (command === "handoff_candidates") {
      return Promise.resolve(defaultCandidates);
    }
    if (command === "create_handoff") {
      const requestId = String(
        (args as { input: { requestId: string } }).input.requestId,
      );
      return new Promise<CreateHandoffReceipt>((resolve) => {
        finishCreate = () => resolve(defaultReceipt(requestId));
      });
    }
    return Promise.resolve({});
  });

  const makeResource = (hash: string, deleted = false) =>
    ({
      ...sessionResource,
      hash,
      deleted,
      files: [{ path: "session.jsonl", hash, size: 4096, executable: false }],
    }) as ProjectResource;

  const makeState = (resource: ProjectResource) =>
    ({
      user: "alice",
      config: { apiUrl: "https://api.example", mode: "cloud", syncMinutes: 5 },
      projects: [
        {
          id: "project-1",
          name: "Project",
          role: "owner",
          governed: false,
          sources: [],
        },
      ],
      resources: [resource],
      outbox: [],
      bindings: [],
      sync: { online: true },
    }) as unknown as Snapshot;

  const ui = (resource: ProjectResource) => (
    <ResourceMenuProvider
      resources={[resource]}
      scope="test"
      state={makeState(resource)}
      busy={false}
      act={fn}
      onOpen={fn}
      onReview={fn}
      onOpenRequests={fn}
      onNotice={fn}
      onError={fn}
      onRefresh={fn}
    >
      <ResourceItemMenu resource={resource}>
        {() => <button type="button">Session row</button>}
      </ResourceItemMenu>
    </ResourceMenuProvider>
  );

  const initial = makeResource("h1");
  const { rerender } = render(ui(initial));
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("auth_capabilities", {
      apiUrl: "https://api.example",
    }),
  );

  fireEvent.contextMenu(screen.getByRole("button", { name: "Session row" }));
  await act(() => new Promise((done) => setTimeout(done)));
  fireEvent.keyDown(screen.getByRole("menuitem", { name: "More actions" }), {
    key: "ArrowRight",
  });
  const submenu = await screen.findByRole("menu", { name: "More actions" });
  fireEvent.click(
    within(submenu).getByRole("menuitem", { name: "Share handoff link…" }),
  );

  await screen.findByLabelText(/CLAUDE\.md/);
  fireEvent.click(screen.getByLabelText(/CLAUDE\.md/));

  // Live session update bumps hash & files -> dialog stays open with the user's choices intact
  rerender(ui(makeResource("h2")));
  expect(
    (screen.getByLabelText(/CLAUDE\.md/) as HTMLInputElement).checked,
  ).toBe(false);
  expect(
    screen.queryByText(/no longer available|Account or service changed/),
  ).toBeNull();

  // Start create, then mark session deleted while create_handoff is still in flight
  chooseUnlisted();
  fireEvent.click(screen.getByRole("button", { name: "Create link" }));
  await waitFor(() =>
    expect(
      (
        screen.getByRole("button", {
          name: "Creating link…",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true),
  );
  rerender(ui(makeResource("h2", true)));

  // In-flight create must not be hidden behind an enabled Close button or stale screen
  expect(
    screen
      .getAllByRole("button", { name: /^Close$/ })
      .every((button) => (button as HTMLButtonElement).disabled),
  ).toBe(true);
  expect(screen.queryByText(/no longer available/)).toBeNull();
  expect(screen.getByRole("button", { name: "Creating link…" })).toBeTruthy();

  // Resolving create_handoff delivers the one-time receipt cleanly
  await act(async () => {
    finishCreate(defaultReceipt("ignored"));
  });
  expect(
    ((await screen.findByLabelText("Handoff link")) as HTMLInputElement).value,
  ).toBe(validUrl);
});

test("uses explicit bridge retry disposition and preserves requestId for retryable/unconfirmed failures", async () => {
  const seenRequestIds: string[] = [];
  let attempt = 0;
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "handoff_candidates") return defaultCandidates;
    if (command === "create_handoff") {
      attempt += 1;
      const input = (args as { input: { requestId: string } }).input;
      seenRequestIds.push(input.requestId);
      if (attempt === 1) {
        throw {
          kind: "general",
          message:
            "You reached the hourly limit for new handoffs. Try again later.",
          preserveRequestId: true,
        };
      }
      if (attempt === 2) {
        throw {
          kind: "general",
          message:
            "The Thencee service returned an unexpected handoff link. Nothing was opened.",
          preserveRequestId: true,
        };
      }
      if (attempt === 3) {
        throw "You reached the hourly limit for new handoffs. Try again later.";
      }
      if (attempt === 4) {
        throw "The Thencee service returned an unexpected handoff link. Nothing was opened.";
      }
      if (attempt === 5) {
        // Invalid client receipt URL after invoke resolves must also preserve requestId
        return defaultReceipt(input.requestId, {
          url: "https://other.example/handoff/" + "a".repeat(64),
        });
      }
      if (attempt === 6) {
        // Explicit terminal conflict clears requestId on next submission
        throw {
          kind: "general",
          message: "This request ID was already used for a different handoff",
          preserveRequestId: false,
        };
      }
      if (attempt === 7) {
        // Explicit secret error renders secret alert cleanly & clears requestId
        throw {
          kind: "secret",
          message:
            "This handoff still contains a recognized secret. Nothing was shared.",
          preserveRequestId: false,
        };
      }
      return defaultReceipt(input.requestId);
    }
    return {};
  });

  render(
    <BrowserHandoffDialog
      resource={sessionResource}
      accountId="alice"
      serviceOrigin="https://api.example"
      linkOrigin="https://dashboard.example"
      stale={false}
      onClose={vi.fn()}
    />,
  );

  await screen.findByLabelText(/CLAUDE\.md/);

  chooseUnlisted();
  fireEvent.click(screen.getByRole("button", { name: "Create link" }));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "hourly limit",
  );

  // Attempts 2-6 share exact requestId with attempt 1
  for (const fragment of [
    "unexpected handoff link",
    "hourly limit",
    "unexpected handoff link",
    "unexpected handoff link",
    "already used for a different handoff",
  ]) {
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect((await screen.findByRole("alert")).textContent).toContain(fragment);
  }

  // Attempt 7 after terminal 409 conflict mints fresh requestId, hits secret alert
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  const secretAlert = await screen.findByRole("alert");
  expect(secretAlert.textContent).toContain("Secret found");
  expect(secretAlert.textContent).toContain("recognized secret");
  expect(secretAlert.textContent).not.toContain("HANDOFF_SECRET:");

  // Attempt 8 after secret alert also mints fresh requestId & succeeds
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByLabelText("Handoff link");

  expect(seenRequestIds).toHaveLength(8);
  expect(new Set(seenRequestIds.slice(0, 6)).size).toBe(1);
  expect(seenRequestIds[6]).not.toBe(seenRequestIds[0]);
  expect(seenRequestIds[7]).not.toBe(seenRequestIds[6]);
  expect(seenRequestIds[7]).not.toBe(seenRequestIds[0]);
});

test("classifies legacy stripped 400 strings and plain message objects without rendering [object Object]", async () => {
  const seenRequestIds: string[] = [];
  let attempt = 0;
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "handoff_candidates") return defaultCandidates;
    if (command === "create_handoff") {
      attempt += 1;
      const input = (args as { input: { requestId: string } }).input;
      seenRequestIds.push(input.requestId);
      if (attempt === 1) throw "Invalid request";
      if (attempt === 2) throw "Invalid handoff title";
      if (attempt === 3) throw { message: "400: Bad payload" };
      if (attempt === 4) {
        throw {
          message:
            "The Thencee service returned an unexpected handoff link. Nothing was opened.",
        };
      }
      return defaultReceipt(input.requestId);
    }
    return {};
  });

  render(
    <BrowserHandoffDialog
      resource={sessionResource}
      accountId="alice"
      serviceOrigin="https://api.example"
      linkOrigin="https://dashboard.example"
      stale={false}
      onClose={vi.fn()}
    />,
  );

  await screen.findByLabelText(/CLAUDE\.md/);

  chooseUnlisted();
  fireEvent.click(screen.getByRole("button", { name: "Create link" }));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Invalid request",
  );

  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Invalid handoff title",
  );

  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  const badPayloadAlert = await screen.findByRole("alert");
  expect(badPayloadAlert.textContent).toContain("400: Bad payload");
  expect(badPayloadAlert.textContent).not.toContain("[object Object]");

  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  const unexpectedAlert = await screen.findByRole("alert");
  expect(unexpectedAlert.textContent).toContain("unexpected handoff link");
  expect(unexpectedAlert.textContent).not.toContain("[object Object]");

  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByLabelText("Handoff link");

  expect(seenRequestIds).toHaveLength(5);
  // Each terminal 400 minted a fresh requestId on the following retry, while attempt 4 preserved for attempt 5.
  expect(seenRequestIds[1]).not.toBe(seenRequestIds[0]);
  expect(seenRequestIds[2]).not.toBe(seenRequestIds[1]);
  expect(seenRequestIds[3]).not.toBe(seenRequestIds[2]);
  expect(seenRequestIds[4]).toBe(seenRequestIds[3]);
});

test("keeps the incoming reviewed snapshot through creation and blocks another send after the content changes", async () => {
  const selection = {
    conflictId: "incoming",
    reviewed: {
      projectId: sessionResource.projectId,
      resourceId: sessionResource.resourceId,
      source: sessionResource.source,
      files: [{ path: "session.jsonl", hash: "incoming-hash" }],
    },
  };
  const sessionSnapshot = {
    conflictId: "incoming",
    snapshotHash: "candidate-hash",
    title: "Incoming session",
  };
  const changed =
    "The session or a selected memory changed. Reopen the handoff to review it again.";
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === "handoff_candidates")
      return { ...defaultCandidates, sessionSnapshot };
    if (command === "create_handoff") throw new Error(changed);
    return {};
  });
  render(
    <BrowserHandoffDialog
      resource={sessionResource}
      accountId="alice"
      serviceOrigin="https://api.example"
      linkOrigin="https://dashboard.example"
      sessionSelection={selection}
      stale={false}
      onClose={vi.fn()}
    />,
  );
  await screen.findByLabelText(/CLAUDE\.md/);
  expect(invoke).toHaveBeenCalledWith(
    "handoff_candidates",
    expect.objectContaining({ sessionSnapshot: selection }),
  );
  fireEvent.click(screen.getByLabelText(/CLAUDE\.md/));
  fireEvent.click(screen.getByLabelText(/Webhook retry architecture notes/));
  chooseUnlisted();
  fireEvent.click(screen.getByRole("button", { name: "Create link" }));
  await screen.findByText("Reopen the session to review it");
  expect(invoke).toHaveBeenCalledWith("create_handoff", {
    input: expect.objectContaining({
      sessionSnapshot,
      memoryVersions: { "mem-2": "notes-version" },
    }),
  });
  expect(
    screen.queryByRole("button", { name: /Try again|Create link/ }),
  ).toBeNull();
});

test.each([
  { kind: "memory", region: "Project memories", field: "memories" },
  { kind: "skill", region: "Project skills", field: "skills" },
])(
  "individual choices and bulk selection respect the 50-$kind limit",
  async ({ kind, region, field }) => {
    const candidates = Array.from({ length: 52 }, (_, index) => ({
      ...defaultCandidates.memories[0],
      id: String(index),
      title: kind + " " + index,
      preselected: index < 51,
    }));
    vi.mocked(invoke).mockResolvedValue({
      ...defaultCandidates,
      [field]: candidates,
    });
    render(
      <BrowserHandoffDialog
        resource={sessionResource}
        accountId="alice"
        serviceOrigin="https://api.example"
        linkOrigin="https://dashboard.example"
        supportsSkills={kind === "skill"}
        stale={false}
        onClose={vi.fn()}
      />,
    );
    await screen.findByText("14 messages");
    if (kind === "skill")
      fireEvent.click(screen.getByRole("button", { name: "Skills 50/50" }));
    const attachments = within(screen.getByRole("region", { name: region }));
    const boxes = attachments.getAllByRole<HTMLInputElement>("checkbox");
    expect(boxes.filter((box) => box.checked)).toHaveLength(50);
    expect(boxes[50].disabled).toBe(true);
    fireEvent.click(attachments.getByRole("button", { name: "Clear all" }));
    expect(boxes.every((box) => !box.checked && !box.disabled)).toBe(true);
    fireEvent.click(
      attachments.getByRole("button", { name: "Select up to 50" }),
    );
    expect(boxes.filter((box) => box.checked)).toHaveLength(50);
    expect(boxes[50].disabled).toBe(true);
    expect(attachments.getByText("50/50")).toBeTruthy();
    fireEvent.click(boxes[0]);
    fireEvent.click(boxes[50]);
    expect(boxes[50].checked).toBe(true);
    fireEvent.click(attachments.getByRole("button", { name: "Clear all" }));
    expect(boxes.some((box) => box.checked)).toBe(false);
  },
);

test("revokes the new link in one click and retries after a failure", async () => {
  let attempts = 0;
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "handoff_candidates") return defaultCandidates;
    if (command === "create_handoff")
      return defaultReceipt(
        (args as { input: { requestId: string } }).input.requestId,
      );
    if (command === "revoke_handoff") {
      attempts += 1;
      if (attempts === 1)
        throw "Couldn’t reach your Thencee service. Reconnect and try again.";
    }
    return {};
  });
  render(
    <BrowserHandoffDialog
      resource={sessionResource}
      accountId="alice"
      serviceOrigin="https://api.example"
      linkOrigin="https://dashboard.example"
      stale={false}
      onClose={vi.fn()}
    />,
  );
  await screen.findByLabelText(/CLAUDE\.md/);
  chooseUnlisted();
  fireEvent.click(screen.getByRole("button", { name: "Create link" }));
  fireEvent.click(await screen.findByRole("button", { name: "Revoke" }));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Couldn’t revoke the link.",
  );
  expect(screen.getByLabelText("Handoff link")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Revoke" }));
  await screen.findByText("Link revoked");
  expect(invoke).toHaveBeenLastCalledWith("revoke_handoff", {
    id: "22222222-2222-4222-8222-222222222222",
    accountId: "alice",
    serviceOrigin: "https://api.example",
  });
  expect(screen.queryByLabelText("Handoff link")).toBeNull();
  expect(screen.queryByRole("button", { name: "Revoke" })).toBeNull();
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Done" }),
    ),
  );
});

test("starts the clipboard write inside the click when the browser supports it", async () => {
  const items: { "text/plain": Promise<Blob> }[] = [];
  vi.stubGlobal(
    "ClipboardItem",
    function ClipboardItem(data: { "text/plain": Promise<Blob> }) {
      items.push(data);
    },
  );
  const write = vi.fn(async () => {
    await items[0]["text/plain"];
  });
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { write, writeText: vi.fn() },
  });
  let finish: () => void = () => {};
  vi.mocked(invoke).mockImplementation((command, args) => {
    if (command === "handoff_candidates")
      return Promise.resolve(defaultCandidates);
    const { requestId } = (args as { input: { requestId: string } }).input;
    return new Promise((resolve) => {
      finish = () => resolve(defaultReceipt(requestId));
    });
  });
  render(
    <BrowserHandoffDialog
      resource={sessionResource}
      accountId="alice"
      serviceOrigin="https://api.example"
      linkOrigin="https://dashboard.example"
      stale={false}
      onClose={vi.fn()}
    />,
  );
  await screen.findByLabelText(/CLAUDE\.md/);
  chooseUnlisted();
  fireEvent.click(screen.getByRole("button", { name: "Create link" }));
  expect(write).toHaveBeenCalledTimes(1);
  await act(async () => finish());
  await screen.findByRole("button", { name: "Copied" });
  expect((await items[0]["text/plain"]).size).toBe(validUrl.length);
});
