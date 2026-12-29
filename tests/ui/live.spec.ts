import { expect, test, type Page } from "./support/test.js";
import { openLive, photo } from "./fixtures/live.js";
import { openLibrary } from "./support/library.js";
import type { LibraryWindow } from "./fixtures/resource-library.js";
import type {
  Local,
  Message,
} from "../../apps/mac/src/components/sessions/live/session.js";

// The open canvas's row names it and marks a fork, even when the list
// is collapsed.
const currentCanvas = (page: Page) =>
  page.locator('.live-option[aria-current="true"]');
const notFork = /^(?!.*Fork).*Review the migration/;

// A hidden canvas list stays mounted, inert, in a slot that animates to
// zero width.
async function expectListHidden(page: Page) {
  await expect(page.locator(".live-directory-slot")).toHaveAttribute(
    "data-hidden",
    "true",
  );
  await expect(page.locator(".live-directory")).not.toBeInViewport();
}
async function expectListShown(page: Page) {
  await expect(page.locator(".live-directory-slot")).not.toHaveAttribute(
    "data-hidden",
  );
  await expect(page.locator(".live-directory")).toBeInViewport({ ratio: 1 });
}

// Shares the open canvas with Mira on Can view. Changes apply on Save.
async function shareWithMiraViewing(page: Page) {
  await page.getByRole("button", { name: "Canvas settings" }).click();
  const settings = page.getByRole("dialog", { name: "Canvas settings" });
  await settings
    .getByRole("group", { name: "Who can see this" })
    .getByRole("button", { name: "Team" })
    .click();
  // Writers start at Can prompt.
  await settings.getByRole("combobox", { name: "Mira: Can prompt" }).click();
  await page.getByRole("option", { name: "Can view" }).click();
  await settings.getByRole("button", { name: "Save" }).click();
  return settings;
}

type TypingWindow = LibraryWindow & {
  __TAURI_INTERNALS__: {
    invoke: (
      command: string,
      args?: Record<string, unknown>,
    ) => Promise<unknown>;
  };
  typingProbe: {
    reads: number;
    renderReads: number;
    revision: number;
  };
};

test("typing in a long Live conversation leaves its transcript alone while agent updates arrive", async ({
  page,
}) => {
  await openLive(page, "queue");
  await page.evaluate(() => {
    const win = window as unknown as TypingWindow;
    const probe = { reads: 0, renderReads: 0, revision: 0 };
    win.typingProbe = probe;
    const invoke = win.__TAURI_INTERNALS__.invoke;
    const messages: Message[] = Array.from({ length: 80 }, (_, index) => ({
      role: index % 2 ? "assistant" : "user",
      text: `Conversation message ${index + 1}`,
    }));
    win.__TAURI_INTERNALS__.invoke = async (command, args) => {
      const result = await invoke(command, args);
      if (
        command !== "live_command" ||
        (args?.action !== "open" && args?.action !== "local")
      )
        return result;
      if (args.action === "local") probe.reads++;
      const tools = Array.from({ length: 128 }, (_, index) => ({
        id: `tool-${index}`,
        name: "Shell",
        position: Math.floor((index * messages.length) / 128),
        get input() {
          probe.renderReads++;
          return `Inspect step ${index}`;
        },
        output:
          index === 127 ? `Tool output ${probe.revision}` : "Previous output",
        status: index === 127 ? "running" : "completed",
      }));
      return {
        ...(result as Local),
        source: "codex",
        state: "working",
        turnId: "typing-turn",
        control: "redirect",
        connection: undefined,
        shareable: false,
        roomId: "",
        messages: messages.map((message) => ({ ...message })),
        timeline: { model: "local", effort: "high", tools },
        partial: `Incoming update ${probe.revision}`,
      } satisfies Local;
    };
  });
  await page.getByRole("button", { name: /Review the migration/ }).click();
  const field = page.getByRole("textbox", { name: "Message", exact: true });
  await expect(field).toBeVisible();
  await expect(page.locator(".live-message")).toHaveCount(81);
  await expect(page.locator(".session-call")).toHaveCount(128);
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as TypingWindow).typingProbe.reads,
      ),
    )
    .toBeGreaterThan(0);

  const running = page.locator('.session-call[data-state="running"]');
  // A group with a running step starts open.
  await expect(
    page.locator(".session-calls").filter({ has: running }),
  ).toHaveAttribute("open", "");
  await running.locator("summary").click();
  await expect(running).toHaveAttribute("open", "");
  await expect(
    running.getByText("Tool output 0", { exact: false }),
  ).toBeVisible();
  await field.focus();
  await page.evaluate(() => {
    (window as unknown as TypingWindow).typingProbe.renderReads = 0;
  });
  const draft = "A draft in a long session";
  await field.pressSequentially(draft);
  await expect(field).toHaveValue(draft);
  expect(
    await page.evaluate(
      () => (window as unknown as TypingWindow).typingProbe.renderReads,
    ),
  ).toBe(0);

  const timer = await page.evaluate(() => {
    const win = window as unknown as TypingWindow;
    return window.setInterval(() => {
      win.typingProbe.revision++;
      win.library.emitLiveChange();
    }, 65);
  });
  const appended = " while the agent is working";
  try {
    await field.pressSequentially(appended, { delay: 35 });
    await expect(field).toHaveValue(draft + appended);
    await expect(field).toBeFocused();
  } finally {
    await page.evaluate((id) => window.clearInterval(id), timer);
  }
  const latest = await page.evaluate(() => {
    const win = window as unknown as TypingWindow;
    win.library.emitLiveChange();
    return win.typingProbe.revision;
  });
  expect(latest).toBeGreaterThan(0);
  await expect(
    page.getByText(`Incoming update ${latest}`, { exact: true }),
  ).toBeVisible();
  await expect(running).toHaveAttribute("open", "");
  await expect(
    running.getByText(`Tool output ${latest}`, { exact: false }),
  ).toBeVisible();
  await expect(field).toHaveValue(draft + appended);
});

test("shared sessions appear once above private sessions and keep host controls", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1160, height: 800 });
  await openLive(page, "shared");
  const list = page.locator(".live-list");
  const mine = list.getByRole("button", { name: /Review the migration/ });
  await expect(mine).toHaveCount(1);
  await expect(mine).toHaveAccessibleName(/Shared by you/);
  await expect(list.getByRole("heading")).toHaveText(["Team"]);
  await mine.click();
  await page.getByRole("button", { name: "Canvas settings" }).click();
  await page
    .getByRole("dialog", { name: "Canvas settings" })
    .getByRole("button", { name: "Stop sharing" })
    .click();
  await page
    .getByRole("dialog", { name: "Stop sharing?" })
    .getByRole("button", { name: "Stop sharing" })
    .click();
  await expect(list.getByRole("heading")).toHaveText(["On this Mac"]);
  await expect(mine).toHaveAttribute("aria-current", "true");
  await expect(mine).not.toHaveAccessibleName(/Shared by/);
});

test("pressing Enter twice on Save keeps the canvas shared", async ({
  page,
}) => {
  await openLive(page, "shared");
  const mine = page.getByRole("button", { name: /Review the migration/ });
  await mine.click();
  await page.getByRole("button", { name: "Canvas settings" }).click();
  const settings = page.getByRole("dialog", { name: "Canvas settings" });
  await settings.getByRole("button", { name: "Only me" }).click();
  await settings.getByRole("button", { name: "Save" }).press("Enter");
  const confirm = page.getByRole("dialog", { name: "Stop sharing?" });
  await expect(
    confirm.getByRole("button", { name: "Back", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(settings).toBeVisible();
  await settings.getByRole("button", { name: "Close", exact: true }).click();
  await expect(mine).toHaveAccessibleName(/Shared by you/);
});

test("a teammate's session names its owner and is sorted ahead of this Mac", async ({
  page,
}) => {
  await openLive(page);
  const list = page.locator(".live-list");
  await expect(list.getByRole("heading")).toHaveText(["Team", "On this Mac"]);
  await expect(list.locator("h3 .ui-icon")).toHaveCount(2);
  await expect(list.locator(".live-option")).toHaveCount(2);
  await expect(list.locator(".live-option").first()).toHaveAccessibleName(
    /Fix the release checklist.*Shared by Morgan/,
  );
});

test("a project writer can inspect sources, edit, steer and withdraw a queued prompt", async ({
  page,
}) => {
  await openLive(page);
  await page.getByRole("button", { name: /Fix the release checklist/ }).click();
  await expect(page.getByText(/The release job/)).toBeVisible();
  await page.getByRole("button", { name: "2 files", exact: true }).click();
  const sources = page.getByRole("complementary", { name: "Sources" });
  await expect(
    sources.getByRole("button", { name: "scripts/release.ts" }),
  ).toBeVisible();
  await sources.getByRole("button", { name: "Close panel" }).click();
  const message = page.getByRole("textbox", { name: "Message", exact: true });
  await message.fill("Check the fallback.");
  await page.getByRole("button", { name: "Queue", exact: true }).click();
  await expect(message).toHaveValue("");
  await message.press("ArrowUp");
  await expect(message).toHaveValue("Check the fallback.");
  await message.press("Escape");
  await expect(message).toHaveValue("");
  await page.getByRole("button", { name: "Edit Check the fallback." }).click();
  await message.fill("Check the rollback command in the release script.");
  await page.getByRole("button", { name: "Save edit" }).click();
  await expect(
    page.getByText("Check the rollback command in the release script.", {
      exact: true,
    }),
  ).toBeVisible();
  await page
    .getByLabel("Message queue")
    .getByRole("button", { name: "Steer", exact: true })
    .click();
  await expect(page.getByText(/Alex · steering/)).toBeVisible();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.getByText(/Alex · steering/)).toHaveCount(0);
  await message.fill("Check for a failing test.");
  await message.press("Meta+Enter");
  await expect(page.getByText(/Alex · steering/)).toBeVisible();
  const picker = page.waitForEvent("filechooser");
  await message.press("Meta+u");
  await (await picker).setFiles([]);
});

// App bug: the side panel's sources never call the conversation's
// focusSource (it only runs from the old popover's onCloseAutoFocus).
test("a source in the side panel jumps to the message that cited it", async ({
  page,
}) => {
  await openLive(page);
  await page.getByRole("button", { name: /Fix the release checklist/ }).click();
  await page.getByRole("button", { name: "2 files", exact: true }).click();
  await page
    .getByRole("complementary", { name: "Sources" })
    .getByRole("button", { name: "scripts/release.ts" })
    .click();
  await expect(
    page.getByRole("article").filter({ hasText: "The release job" }),
  ).toBeFocused();
});

test("moving an active session keeps the same transcript and focuses the composer in one click", async ({
  page,
}) => {
  await openLive(page, "moving");
  await page.getByRole("button", { name: /Review the migration/ }).click();
  await expect(page.getByText(/The release job/)).toBeVisible();
  await page
    .getByRole("button", { name: "Continue here", exact: true })
    .click();
  await expect(page.getByRole("button", { name: "Moving…" })).toBeDisabled();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByText(/The release job/)).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event("finishTurn")));
  await expect(page.getByText("Ready to review.")).toHaveCount(1);
  await expect(currentCanvas(page)).toHaveAttribute("aria-label", notFork);
  await expect(
    page.getByRole("textbox", { name: "Message", exact: true }),
  ).toBeFocused();
});

test("a pending move keeps the shared room open and can be canceled", async ({
  page,
}) => {
  await openLive(page, "waiting");
  await page.getByRole("button", { name: /Review the migration/ }).click();
  const move = page.getByRole("button", { name: "Move session", exact: true });
  await move.click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  // The shared canvas stays listed under Team while the move waits.
  await expect(currentCanvas(page)).toHaveAttribute(
    "aria-label",
    /Review the migration.*Shared by you/,
  );
  const cancel = page.getByRole("button", { name: "Cancel move" });
  await expect(cancel).toBeFocused();
  await expect(
    page.getByRole("textbox", { name: "Message", exact: true }),
  ).toHaveCount(0);
  await cancel.click();
  await expect(move).toBeEnabled();
  await expect(page.getByRole("button", { name: "Cancel move" })).toHaveCount(
    0,
  );
});

test("a failed move can be retried and resumes in place automatically", async ({
  page,
}) => {
  await openLive(page, "released");
  await page.getByRole("button", { name: /Review the migration/ }).click();
  const move = page.getByRole("button", { name: "Move session", exact: true });
  await move.click();
  await expect(page.getByRole("alert")).toContainText(
    "Couldn’t move this session.",
  );
  await move.click();
  const cancel = page.getByRole("button", { name: "Cancel move" });
  await expect(cancel).toBeVisible();
  // Sharing waits until the move finishes.
  const settings = page.getByRole("dialog", { name: "Canvas settings" });
  const team = settings
    .getByRole("group", { name: "Who can see this" })
    .getByRole("button", { name: "Team" });
  await page.getByRole("button", { name: "Canvas settings" }).click();
  await expect(settings).toContainText(
    "Finish or cancel the move before editing.",
  );
  await expect(team).toBeDisabled();
  await page.keyboard.press("Escape");
  await cancel.focus();
  await page.evaluate(() => window.dispatchEvent(new Event("writerClosed")));
  await expect(
    page.getByRole("textbox", { name: "Message", exact: true }),
  ).toBeFocused();
  await expect(cancel).toHaveCount(0);
  await expect(currentCanvas(page)).toHaveAttribute("aria-label", notFork);
  await page.getByRole("button", { name: "Canvas settings" }).click();
  await expect(team).toBeEnabled();
});

for (const mode of ["queue", "shared-queue"] as const) {
  test(`the original session accepts images through the ${mode} without steering`, async ({
    page,
  }) => {
    await openLive(page, mode);
    await page.getByRole("button", { name: /Review the migration/ }).click();
    const prompt = page.getByRole("textbox", { name: "Message", exact: true });
    await expect(
      page.getByText(/Review requests and change settings/),
    ).toBeVisible();
    await expect(
      page.locator(".session-model, .session-permission"),
    ).toHaveCount(0);
    await page.locator(".session-editor input[type=file]").setInputFiles(photo);
    await expect(
      page.getByRole("button", { name: "Preview image 1" }),
    ).toBeVisible();
    await prompt.fill("Review this image");
    await prompt.press("Enter");
    await expect(
      page.getByText(/Queued in the original session/),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Steer", exact: true }),
    ).toHaveCount(0);
    if (mode === "shared-queue") {
      await expect(
        page.getByRole("button", { name: "Cancel message" }),
      ).toHaveCount(0);
      await expect(page.getByLabel("Message queue").locator("img")).toHaveCount(
        1,
      );
    } else {
      await prompt.fill("Another message");
      await expect(
        page.getByRole("button", { name: "Send", exact: true }),
      ).toBeDisabled();
      await prompt.press("Enter");
      await expect(prompt).toHaveValue("Another message");
      await page.getByRole("button", { name: "Canvas settings" }).click();
      const settings = page.getByRole("dialog", { name: "Canvas settings" });
      await settings.getByRole("button", { name: "Close canvas" }).click();
      await expect(
        page.getByRole("dialog", { name: "Close local session?" }),
      ).toContainText("Unsent prompts will be discarded.");
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Cancel message" }).click();
      await expect(
        page.getByRole("button", { name: "Send", exact: true }),
      ).toBeEnabled();
      await expect(prompt).toHaveValue("Another message");
    }
  });
}

// App bug: Canvas settings lets the owner pick Team and Save while a
// private message still waits for delivery. Main disabled sharing here.
test("sharing waits for a pending private message", async ({ page }) => {
  await openLive(page, "queue");
  await page.getByRole("button", { name: /Review the migration/ }).click();
  await page.locator(".session-editor input[type=file]").setInputFiles(photo);
  const prompt = page.getByRole("textbox", { name: "Message", exact: true });
  await prompt.fill("Review this image");
  await prompt.press("Enter");
  await expect(page.getByText(/Queued in the original session/)).toBeVisible();
  await page.getByRole("button", { name: "Canvas settings" }).click();
  await expect(
    page
      .getByRole("dialog", { name: "Canvas settings" })
      .getByRole("group", { name: "Who can see this" })
      .getByRole("button", { name: "Team" }),
  ).toBeDisabled();
});

for (const mode of ["paused", "private-active"] as const) {
  test(`continue with full controls from a ${mode} session`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 880, height: 640 });
    await openLive(page, mode);
    await expect(
      page.getByRole("button", { name: /Launch .* with Live/ }),
    ).toHaveCount(0);
    await page.getByRole("button", { name: /Review the migration/ }).click();
    const transcript = page.locator(".live-transcript");
    const button = page.getByRole("button", { name: "Continue here" });
    await expect(button).toBeInViewport({ ratio: 1 });
    await expect(button).toHaveCSS("box-shadow", "none");
    await expect(
      page
        .locator(".live-heading")
        .getByRole("button", { name: "Continue here" }),
    ).toHaveCount(0);
    await expect(page.locator(".live-dock-wrap")).toBeHidden();
    const pane = await page.locator(".live-chat").boundingBox();
    const action = await button.boundingBox();
    expect(action!.x + action!.width / 2).toBeCloseTo(
      pane!.x + pane!.width / 2,
      0,
    );
    expect(pane!.y + pane!.height - action!.y - action!.height).toBe(24);
    if (mode === "private-active") {
      await transcript.evaluate((node) => node.scrollTo(0, 0));
      await expect(
        transcript.locator(".live-message").first(),
      ).toBeInViewport();
      await expect(
        transcript.locator(".live-message").last(),
      ).not.toBeInViewport();
      expect(await button.boundingBox()).toEqual(action);
    }
    await button.click();
    const prompt = page.getByRole("textbox", { name: "Message", exact: true });
    await expect(prompt).toBeFocused();
    await expect(page.getByRole("button", { name: "Cancel move" })).toHaveCount(
      0,
    );
    // Continuing a private session makes a copy, marked in the list.
    await expect(currentCanvas(page)).toHaveAttribute(
      "aria-label",
      /Review the migration.*Fork/,
    );
    await expect(page.locator(".session-model")).toBeEnabled();
    await expect(page.locator(".session-permission")).toBeEnabled();
    await expect(
      page.getByText(/Review requests and change settings|After Stop/),
    ).toHaveCount(0);
    await prompt.fill("Review this change");
    await prompt.press("Enter");
    await expect(
      page.getByText("Review this change", { exact: true }),
    ).toHaveCount(1);
    await expect(page.getByText(/Queued in the original session/)).toHaveCount(
      0,
    );
  });
}

test("a canvas can't be forked from its settings", async ({ page }) => {
  await openLive(page, "owner");
  await page.getByRole("button", { name: /Review the migration/ }).click();
  await page.getByRole("button", { name: "Canvas settings" }).click();
  const settings = page.getByRole("dialog", { name: "Canvas settings" });
  await expect(settings.getByLabel("Name")).toBeVisible();
  await expect(settings.getByText(/Fork/)).toHaveCount(0);
});

test("a text connection keeps reviews and unsupported controls in the original app", async ({
  page,
}) => {
  await openLive(page, "peer");
  await page.getByRole("button", { name: /Review the migration/ }).click();
  await page.getByRole("button", { name: "Move session", exact: true }).click();
  await expect(page.getByText(/Text only/)).toBeVisible();
  await expect(page.locator(".session-model, .session-permission")).toHaveCount(
    0,
  );
  const prompt = page.getByRole("textbox", { name: "Message", exact: true });
  await page.locator(".session-editor input[type=file]").setInputFiles(photo);
  await expect(
    page.getByText(/Send images from the original session/),
  ).toBeVisible();
  await prompt.fill("Check after release");
  await prompt.press("Enter");
  await expect(
    page.getByRole("article").filter({ hasText: "Check after release" }),
  ).toHaveCount(1);
  await page.getByRole("button", { name: "Canvas settings" }).click();
  await page
    .getByRole("dialog", { name: "Canvas settings" })
    .getByRole("button", { name: "Close canvas" })
    .click();
  await expect(
    page.getByRole("dialog", { name: "Close local session?" }),
  ).toContainText("The original session will keep running.");
});

test("an owner reviews history, moves the session, and can veto outside Live", async ({
  page,
}) => {
  await openLive(page, "owner");
  await page.getByRole("button", { name: /Review the migration/ }).click();
  await page.getByRole("button", { name: "Move session", exact: true }).click();
  const settings = await shareWithMiraViewing(page);
  await expect(settings).toBeHidden();
  await expect(page.locator(".live-list").getByRole("heading")).toHaveText([
    "Team",
  ]);
  await expect(page.locator(".live-option")).toHaveAccessibleName(
    /Shared by you/,
  );
  await page.getByRole("button", { name: "Canvas settings" }).click();
  await expect(
    settings.getByRole("button", { name: "Stop sharing" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await openLibrary(page, "Sessions");
  await page.getByRole("button", { name: /Cancel steer/ }).click();
  await expect(page.getByText(/Morgan wants to steer/)).toHaveCount(0);
});

test("source access errors preserve sharing choices for a retry", async ({
  page,
}) => {
  await openLive(page, "restricted-source");
  await page.getByRole("button", { name: /Review the migration/ }).click();
  await page.getByRole("button", { name: "Move session", exact: true }).click();
  const dialog = await shareWithMiraViewing(page);
  await expect(
    dialog.getByText(/A linked item is missing or restricted/),
  ).toBeVisible();
  await expect(
    dialog.getByRole("combobox", { name: "Mira: Can view" }),
  ).toBeVisible();
  await expect(dialog).not.toContainText("403:");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator(".live-option")).toHaveAccessibleName(
    /Shared by you/,
  );
});

test("compact, older services keep local sessions private and usable", async ({
  page,
}) => {
  await page.setViewportSize({ width: 880, height: 660 });
  await openLive(page, "disabled");
  await expect(page.getByText(/Team sharing is unavailable/)).toBeVisible();
  await page.getByRole("button", { name: /Review the migration/ }).click();
  await page.getByRole("button", { name: "Canvas settings" }).click();
  const settings = page.getByRole("dialog", { name: "Canvas settings" });
  await expect(settings).toContainText("Sharing not allowed");
  await expect(
    settings.getByRole("group", { name: "Who can see this" }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Move session", exact: true }),
  ).toBeEnabled();
});

// App bug: below 800px an open canvas hides the list with CSS, and the old
// .live-back button is gone, so the header toggle can't bring the list back.
test("a compact window can return from a canvas to the list", async ({
  page,
}) => {
  await page.setViewportSize({ width: 880, height: 660 });
  await openLive(page, "disabled");
  const row = page.getByRole("button", { name: /Review the migration/ });
  const canvas = page.locator(".canvas-frame");
  await row.click();
  await expect(canvas).toBeVisible();
  await expect(row).toBeHidden();
  await page.getByRole("button", { name: "Expand canvas list" }).click();
  await expect(row).toBeVisible();
  await expect(canvas).toBeHidden();
  await row.click();
  await expect(canvas).toBeVisible();
  await expect(row).toBeHidden();
});

test("the Notes composer stays aligned when the message status wraps", async ({
  page,
}) => {
  await openLive(page, "shared-peer");
  await page.getByRole("button", { name: /Review the migration/ }).click();
  await page.getByRole("button", { name: "Notes" }).click();
  const editors = page.locator(
    ".live-chat .session-editor, .canvas-note-compose",
  );
  await expect(editors).toHaveCount(2);
  const bottomGap = () =>
    editors.evaluateAll(([message, note]) =>
      Math.abs(
        message.getBoundingClientRect().bottom -
          note.getBoundingClientRect().bottom,
      ),
    );
  const footer = page.locator(".session-foot");
  await expect(footer).toContainText("Text only");
  const wideHeight = await footer.evaluate(
    (node) => node.getBoundingClientRect().height,
  );
  await expect.poll(bottomGap).toBeLessThan(1);
  await page.setViewportSize({ width: 1070, height: 800 });
  await expect
    .poll(() => footer.evaluate((node) => node.getBoundingClientRect().height))
    .toBeGreaterThan(wideHeight);
  await expect.poll(bottomGap).toBeLessThan(1);
});

test("writer attribution and notes stay separate from agent drafts", async ({
  page,
}) => {
  await openLive(page);
  await page.getByRole("button", { name: /Fix the release checklist/ }).click();
  // A teammate sees who hosts the canvas, read-only.
  await page.getByRole("button", { name: "Canvas settings" }).click();
  const settings = page.getByRole("dialog", { name: "Canvas settings" });
  await expect(
    settings.getByRole("listitem").filter({ hasText: "Morgan" }),
  ).toContainText("Owner");
  await settings.getByRole("button", { name: "Done" }).click();
  // Teammates' prompts carry an author line.
  await expect(
    page
      .getByRole("article")
      .filter({ hasText: "Include the migration notes" })
      .locator(".live-author"),
  ).toContainText("Avery");
  const sender = page.getByRole("button", {
    name: "Sent by Avery",
    exact: true,
  });
  await sender.hover();
  await expect(page.getByRole("tooltip")).toHaveText("Avery");
  await sender.focus();
  await sender.press("Escape");
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  // Notes live in the side panel and don't reach the agent until sent.
  await page.getByRole("button", { name: "Notes" }).click();
  const notes = page.getByRole("complementary", { name: "Notes" });
  await expect(notes).not.toHaveCSS("border-left-color", "rgba(0, 0, 0, 0)");
  const addNote = notes.getByRole("button", { name: "Add note" });
  await expect(addNote).toBeDisabled();
  await expect(addNote).toHaveText("");
  const noteField = notes.getByRole("textbox", { name: "Note" });
  await noteField.fill("Pending team sign-off");
  await noteField.press("Shift+Enter");
  await noteField.pressSequentially("@Av");
  await expect(notes.getByRole("option", { name: "Avery" })).toBeVisible();
  await noteField.press("Enter");
  await expect(noteField).toHaveValue("Pending team sign-off\n@Avery ");
  await addNote.click();
  const note = notes
    .getByRole("listitem")
    .filter({ hasText: "Pending team sign-off" });
  await expect(note).toBeVisible();
  await expect(note).toHaveAttribute("data-mine", "true");
  const messageBubble = page
    .locator('.live-message[data-role="user"] .live-markdown')
    .first();
  await expect(note.locator("p")).toHaveCSS(
    "background-color",
    await messageBubble.evaluate(
      (node) => getComputedStyle(node).backgroundColor,
    ),
  );
  await expect(note.getByText("@Avery", { exact: true })).toBeVisible();
  await expect(notes.getByRole("textbox", { name: "Note" })).toHaveValue("");
  const message = page.getByRole("textbox", { name: "Message", exact: true });
  await expect(message).toHaveValue("");
  await expect(page.getByLabel("Message queue")).toHaveCount(0);
  await note.getByRole("button", { name: /Sent by/ }).focus();
  await note.getByRole("button", { name: "Send as prompt" }).click();
  await expect(page.getByLabel("Message queue")).toContainText(
    "Pending team sign-off",
  );
  await expect(notes).toContainText("Sent as prompt by");
  await expect(message).toHaveValue("");
});

test("retrying a team note after a lost response saves it once without prompt access", async ({
  page,
}) => {
  await page.setViewportSize({ width: 880, height: 660 });
  await openLive(page, "note-retry");
  await page.getByRole("button", { name: /Fix the release checklist/ }).click();
  await page.getByRole("button", { name: "Notes" }).click();
  const panel = page.getByRole("complementary", { name: "Notes" });
  const field = panel.getByRole("textbox", { name: "Note" });
  const draft = "Check the rollback plan.";
  await field.fill(draft);
  await field.press("Enter");
  await expect(panel.getByRole("button", { name: "Adding…" })).toBeDisabled();
  await expect(field).toHaveValue(draft);
  await field.press("Enter");
  await panel.getByRole("tab", { name: "Sources" }).click();
  await page.evaluate(() =>
    window.dispatchEvent(new Event("loseNoteResponse")),
  );
  await page.getByRole("tab", { name: "Notes" }).click();
  await expect(panel.getByRole("alert")).toContainText("Connection lost.");
  await expect(field).toHaveValue(draft);
  await panel.getByRole("button", { name: "Add note" }).press("Enter");
  const note = panel.getByRole("listitem");
  await expect(note).toHaveCount(1);
  await expect(note).toContainText(draft);
  await expect(panel.getByRole("alert")).toHaveCount(0);
  await expect(field).toHaveValue("");
  await note.hover();
  await expect(
    note.getByRole("button", { name: "Send as prompt" }),
  ).toHaveCount(0);
});

test("the shared feed confirms a note even when its response is lost", async ({
  page,
}) => {
  await openLive(page, "note-retry");
  await page.getByRole("button", { name: /Fix the release checklist/ }).click();
  await page.getByRole("button", { name: "Notes" }).click();
  const panel = page.getByRole("complementary", { name: "Notes" });
  const field = panel.getByRole("textbox", { name: "Note" });
  await field.fill("Review the checklist.");
  await field.press("Enter");
  await expect(panel.getByRole("button", { name: "Adding…" })).toBeDisabled();
  await page.evaluate(() =>
    (window as unknown as LibraryWindow).library.emitLiveChange("team"),
  );
  await expect(panel.getByRole("listitem")).toContainText(
    "Review the checklist.",
  );
  await expect(field).toHaveValue("");
  await field.fill("Next note");
  await page.evaluate(() =>
    window.dispatchEvent(new Event("loseNoteResponse")),
  );
  await expect(field).toHaveValue("Next note");
  await expect(panel.getByRole("alert")).toHaveCount(0);
});

test("the owner reviews a specific revision before offering it in a draft", async ({
  page,
}) => {
  await openLive(page, "owner");
  await page.getByRole("button", { name: /Review the migration/ }).click();
  await page.getByRole("button", { name: "Move session", exact: true }).click();
  await expect(await shareWithMiraViewing(page)).toBeHidden();
  await page.getByRole("button", { name: "Dismiss", exact: true }).click();
  await expect(page.getByLabel("Pending directions")).toHaveCount(0);
  await page.getByRole("button", { name: "2 files", exact: true }).click();
  const dialog = page.getByRole("complementary", { name: "Sources" });
  await dialog
    .getByRole("button", {
      name: "Review and share code for scripts/release.ts",
    })
    .click();
  await dialog.getByRole("button", { name: "Preview lines" }).first().click();
  await expect(dialog.getByText("release.prepare()")).toBeVisible();
  await dialog.getByRole("button", { name: "Share excerpt" }).click();
  await dialog.getByRole("button", { name: "Ask about this" }).click();
  await expect(
    page.getByRole("textbox", { name: "Message", exact: true }),
  ).toHaveValue(/scripts\/release.ts.*aaaaaaaaaaaa\nrelease.prepare/);
  await expect(page.getByLabel("Message queue")).toHaveCount(0);
});

test("live tools, queue order and attached context stay in the conversation", async ({
  page,
}) => {
  await openLive(page);
  await expect(
    page.getByRole("button", { name: "New Canvas" }).first(),
  ).toBeVisible();
  await page.getByRole("button", { name: /Fix the release checklist/ }).click();
  const group = page.locator(".session-group").last();
  await expect(group.locator("pre")).toBeHidden();
  await group.locator(":scope > summary").click();
  const summary = group.locator(".session-call summary").last();
  await expect(summary).toContainText("failed");
  expect(
    await summary.evaluate(
      (el) => el.clientHeight < 42 && el.scrollWidth <= el.clientWidth,
    ),
  ).toBeTruthy();
  await summary.click();
  await expect(page.locator(".session-call pre").last()).toBeVisible();
  const prompt = page.getByRole("textbox", { name: "Message", exact: true });
  await prompt.fill("Unsent draft");
  await page
    .getByRole("button", { name: "Attach files, skills or MCP tools" })
    .click();
  await page.getByRole("button", { name: /Project files/ }).click();
  const search = page.getByRole("searchbox", { name: "Find project files" });
  await search.fill("releases");
  await search.press("Enter");
  await expect(prompt).toHaveValue("Unsent draft");
  await page.getByRole("button", { name: "docs/releases.md" }).click();
  await prompt.fill("Review the changes");
  await prompt.press("Enter");
  const queue = page.getByLabel("Message queue");
  await expect(queue).toContainText("@docs/releases.md");
  const dropped = await page.evaluateHandle(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(["Dropped draft"], "draft.txt"));
    return transfer;
  });
  await prompt.dispatchEvent("dragover", { dataTransfer: dropped });
  await prompt.dispatchEvent("drop", { dataTransfer: dropped });
  await dropped.dispose();
  await page.getByRole("button", { name: "Remove draft.txt" }).click();
  await expect(queue).not.toContainText("Dropped draft");
  await page.locator(".session-editor input[type=file]").setInputFiles({
    name: "sample.md",
    mimeType: "text/plain",
    buffer: Buffer.from("A release checklist"),
  });
  await page.getByRole("button", { name: "Queue", exact: true }).click();
  await expect(queue).toContainText("A release checklist");
  await queue.getByRole("button", { name: "Prompt options" }).last().click();
  await queue.getByRole("button", { name: "Move up" }).click();
  await expect(queue.getByRole("listitem").first()).toContainText(
    "A release checklist",
  );
});

test("the owner can change mode and rename a running session when the model list fails", async ({
  page,
}) => {
  await openLive(page, "owner");
  await expect(page.getByText("Old example")).toHaveCount(0);
  await page.getByRole("button", { name: "New Canvas" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Canvas name").fill("Review test results");
  const agent = dialog.getByRole("group", { name: "Local agent" });
  const access = dialog.getByRole("radiogroup", {
    name: "Who can see this canvas",
  });
  await expect(
    access.getByRole("radio", { name: "Share with team" }),
  ).toBeChecked();
  const onlyMe = access.getByRole("radio", { name: /Only me/ });
  await onlyMe.click();
  await expect(onlyMe).toBeChecked();
  // Mode is chosen in the message box, so the dialog doesn't repeat it.
  await expect(dialog.getByText("Mode", { exact: true })).toHaveCount(0);
  await agent.getByRole("button", { name: "Claude Code" }).click();
  await agent.getByRole("button", { name: "Codex" }).click();
  await dialog.getByRole("button", { name: "Create Canvas" }).click();
  const mode = page.locator(".session-permission");
  await expect(mode).toContainText("Full access");
  await page.locator(".session-model").click();
  await expect(page.getByText(/Couldn’t load models/)).toBeVisible();
  await page.getByRole("button", { name: "Try again" }).click();
  const card = page.locator(".session-pop");
  await expect(
    card.getByRole("button", { name: "Local model", pressed: true }),
  ).toBeVisible();
  const effort = card.getByRole("button", { name: /^Effort/ });
  await expect(effort).toContainText("High");
  await effort.click();
  const levels = card.getByRole("group", { name: "Effort" });
  await expect(
    levels.getByRole("button", { name: "High", pressed: true }),
  ).toBeVisible();
  await levels.getByRole("button", { name: "Low" }).click();
  await expect(page.locator(".session-model")).toContainText("Low");
  await mode.click();
  await page.getByRole("button", { name: "Auto mode" }).click();
  await expect(mode).toContainText("Auto mode");
  await mode.click();
  await page.getByRole("button", { name: "Plan mode" }).click();
  await expect(mode).toContainText("Plan mode");
  await page.getByRole("button", { name: "Canvas settings" }).click();
  const settings = page.getByRole("dialog", { name: "Canvas settings" });
  await settings.getByLabel("Name").fill("Fix release results");
  await settings.getByRole("button", { name: "Save" }).click();
  await expect(settings).toBeHidden();
  await expect(page.locator(".canvas-title")).toHaveText("Fix release results");
  await expect(mode).toContainText("Plan mode");
});

test("resuming a released session exposes local bypass, plan and auto modes independently of integrations", async ({
  page,
}) => {
  await openLive(page, "owner");
  await page.getByRole("button", { name: /Review the migration/ }).click();
  await page.getByRole("button", { name: "Move session", exact: true }).click();
  await page.locator(".session-permission").click();
  for (const name of ["Bypass permissions", "Plan mode", "Auto mode"])
    await expect(
      page.getByRole("button", { name, exact: true }).last(),
    ).toBeVisible();
  await expect(page.getByText(/Couldn’t load/)).toHaveCount(0);
});

test("an image can be previewed, edited out of a queue entry and steered", async ({
  page,
}) => {
  await openLive(page);
  await page.getByRole("button", { name: /Fix the release checklist/ }).click();
  await expect(
    page.getByText(/Archived example|Disconnected example|Old example/),
  ).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Edit session" })).toHaveCount(
    0,
  );
  const editor = page.locator(".session-editor");
  await editor.locator("input[type=file]").setInputFiles([photo, photo]);
  await editor.getByRole("button", { name: "Preview image 1" }).click();
  await expect(page.getByRole("dialog").getByRole("img")).toBeVisible();
  await page.keyboard.press("Escape");
  await editor.getByRole("textbox").fill("Review this layout");
  await editor.getByRole("button", { name: "Queue", exact: true }).click();
  const queue = page.getByLabel("Message queue");
  await expect(queue.locator("img")).toHaveCount(2);
  await queue.getByRole("button", { name: "Edit Review this layout" }).click();
  await editor.getByRole("button", { name: "Remove image 2" }).click();
  await editor.getByRole("button", { name: "Save edit" }).click();
  await expect(queue.locator("img")).toHaveCount(1);
  await editor.locator("input[type=file]").setInputFiles(photo);
  await expect(
    editor.getByRole("button", { name: "Steer", exact: true }),
  ).toHaveCount(0);
  await editor.getByRole("textbox").press("Meta+Enter");
  await expect(queue.getByText(/Alex · steering/)).toBeVisible();
  await expect(queue.locator("img")).toHaveCount(2);
});

test("slow image preparation stays with the original draft", async ({
  page,
}) => {
  await openLive(page, "shared");
  await page.getByRole("button", { name: /Review the migration/ }).click();
  const editor = page.locator(".session-editor");
  const message = editor.getByRole("textbox");
  await message.fill("Earlier message");
  await message.press("Enter");
  const edit = page.getByRole("button", { name: "Edit Earlier message" });
  await expect(edit).toBeEnabled();
  await message.fill("New caption");
  await page.evaluate(() => {
    const decode = window.createImageBitmap;
    const ready = new Promise<void>((resolve) =>
      window.addEventListener("decode-test", () => resolve(), { once: true }),
    );
    window.createImageBitmap = async (file: ImageBitmapSource) => {
      await ready;
      return decode(file);
    };
  });
  await editor.locator("input[type=file]").setInputFiles({
    name: "example.png",
    mimeType: "image/png",
    buffer: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    ),
  });
  await expect(edit).toBeDisabled();
  await page.locator(".session-model").click();
  await expect(
    editor.getByRole("button", { name: "Queue", exact: true }),
  ).toBeDisabled();
  await page.evaluate(() => window.dispatchEvent(new Event("decode-test")));
  await expect(editor.locator("img")).toHaveCount(1);
  await expect(message).toHaveValue("New caption");
  await edit.click();
  await expect(editor.locator("img")).toHaveCount(0);
  await message.press("Escape");
  await expect(editor.locator("img")).toHaveCount(1);
});

test("the host answers plan questions separately from the shared queue and one-time approvals", async ({
  page,
}) => {
  await page.setViewportSize({ width: 880, height: 660 });
  await openLive(page, "questions");
  await page.getByRole("button", { name: /Review the migration/ }).click();
  // Questions appear above the composer, one at a time.
  const card = page.getByRole("group", { name: "Agent question" });
  const send = card.getByRole("button", { name: "Send answers" });
  const next = card.getByRole("button", { name: "Next" });
  const preview = card.getByRole("radio", { name: /Preview/ });
  await expect(next).toBeDisabled();
  await preview.check();
  await card.getByPlaceholder("Other answer").fill("Sandbox");
  await expect(preview).not.toBeChecked();
  await preview.check();
  await next.click();
  await card.getByRole("checkbox", { name: "Payments" }).check();
  await card.getByRole("checkbox", { name: "Account settings" }).check();
  await card.getByPlaceholder("Other answer").fill("Reports");
  await next.click();
  await expect(send).toBeDisabled();
  await card.getByLabel("Any deployment constraints?").fill("Friday");
  await send.click();
  await expect(card.getByRole("alert")).toContainText("Try sending again.");
  await card.getByRole("button", { name: "Back" }).click();
  await card.getByRole("button", { name: "Back" }).click();
  await expect(preview).toBeChecked();
  await next.click();
  await next.click();
  await send.click();
  const privateField = card.getByLabel("Which code should we use?");
  await expect(privateField).toHaveAttribute("type", "password");
  await expect(privateField).toHaveValue("");
  await privateField.fill("private response");
  await card.getByRole("button", { name: "Skip" }).click();
  const review = page.getByRole("group", { name: "Permission request" });
  await expect(review).toContainText("Run the release checks once");
  await review.getByRole("button", { name: "Deny" }).click();
  await expect(review).toHaveCount(0);
  await expect(card).toHaveCount(0);
  await expect(page.getByText("private response")).toHaveCount(0);
  await expect(page.getByLabel("Message queue")).toHaveCount(0);
});

test("finished and streaming replies format tables and code without interrupting reading", async ({
  page,
}) => {
  await openLive(page, "formatted");
  await page.getByRole("button", { name: /Fix the release checklist/ }).click();
  await expect(
    page.locator("article strong").filter({ hasText: "two sessions" }),
  ).toBeAttached();
  const table = page.getByRole("table");
  await expect(table.getByRole("columnheader")).toHaveCount(3);
  await expect(table.locator("code").first()).toHaveText("29923");
  await expect(page.getByRole("button", { name: "Copy code" })).toBeVisible();
  await page.setViewportSize({ width: 880, height: 660 });
  const transcript = page.locator(".live-transcript");
  await expect
    .poll(() =>
      transcript.evaluate(
        (view) => view.scrollHeight - view.clientHeight - view.scrollTop,
      ),
    )
    .toBeLessThan(2);
  await transcript.evaluate((element) => {
    element.scrollTop = 0;
  });
  await expect(page.getByText("Jump to live")).toHaveCount(0);
  await expect(page.getByText(/Some local sessions/)).toHaveCount(0);
  await expect(page.locator(".session-editor .session-permission")).toHaveCount(
    0,
  );
  await page.getByRole("button", { name: "Canvas settings" }).click();
  await expect(
    page.getByRole("dialog", { name: "Canvas settings" }),
  ).toContainText("Morgan");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "2 files", exact: true }).click();
  const inspector = page.getByRole("complementary", { name: "Sources" });
  await expect(inspector.getByText("+2")).toBeVisible();
  await expect(inspector.getByText("−1")).toBeVisible();
  await inspector
    .getByRole("button", { name: "Shared code for scripts/release.ts" })
    .click();
  await expect(inspector.getByText("+release(checks)")).toBeVisible();
});

test("reopening access respects an owner's watch-only choice", async ({
  page,
}) => {
  await openLive(page, "shared");
  await page.getByRole("button", { name: /Review the migration/ }).click();
  const settings = page.getByRole("dialog", { name: "Canvas settings" });
  await page.getByRole("button", { name: "Canvas settings" }).click();
  await settings.getByRole("combobox", { name: "Morgan: Can prompt" }).click();
  await page.getByRole("option", { name: "Can view" }).click();
  await settings.getByRole("button", { name: "Save" }).click();
  await expect(settings).toHaveCount(0);
  await page.getByRole("button", { name: "Canvas settings" }).click();
  await expect(
    settings.getByRole("combobox", { name: "Morgan: Can view" }),
  ).toBeVisible();
});

test("the insert menu and slash suggestions preserve the same draft and cursor", async ({
  page,
}) => {
  await openLive(page, "formatted");
  await page.getByRole("button", { name: /Fix the release checklist/ }).click();
  const field = page.getByRole("textbox", { name: "Message", exact: true });
  const options = page.getByRole("listbox", { name: "Project suggestions" });
  const plus = page.getByRole("button", {
    name: /Attach files.*skills or MCP tools/,
  });
  const search = page.getByRole("searchbox", { name: "Find MCPs" });
  await field.fill("Review tomorrow");
  await field.evaluate((input) =>
    (input as HTMLTextAreaElement).setSelectionRange(7, 7),
  );
  await plus.press("Enter");
  await page.keyboard.press("ArrowUp");
  await expect(
    page.getByRole("button", { name: "MCP tools", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(search).toBeFocused();
  // One row per MCP server, without its tools or their descriptions.
  await expect(options.getByRole("option")).toHaveText(["git"]);
  await search.fill("missing");
  await expect(page.getByText("No matches.", { exact: true })).toBeVisible();
  await search.press("Enter");
  await expect(field).toHaveValue("Review tomorrow");
  await search.fill("pending");
  await expect(page.getByText("No matches.", { exact: true })).toBeVisible();
  await search.fill("gi");
  await expect(options.getByRole("option", { selected: true })).toHaveText(
    "git",
  );
  await search.press("Enter");
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("Review Use MCP server git tomorrow");
  await expect(page.locator(".session-token")).toHaveCount(1);
  await plus.click();
  await page.getByRole("button", { name: "Skills /", exact: true }).click();
  const skills = page.getByRole("searchbox", { name: "Find skills" });
  await expect(skills).toBeFocused();
  await skills.press("Escape");
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("Review Use MCP server git tomorrow");
  await plus.click();
  await page.getByRole("button", { name: "Skills /", exact: true }).click();
  await skills.fill("changelog");
  await skills.press("Tab");
  await expect(field).toHaveValue(
    "Review Use MCP server git $release-notes tomorrow",
  );
  await field.fill("Inspect /pending");
  await expect(options.getByRole("option")).toContainText("git/status");
  await field.press("Enter");
  await expect(field).toHaveValue("Inspect Use MCP tool git/status ");
  await plus.click();
  await page.getByRole("button", { name: "Skills /", exact: true }).click();
  await page.keyboard.press("Escape");
  await plus.click();
  await page.getByRole("button", { name: "MCP tools", exact: true }).click();
  await options.getByRole("option", { name: "git", exact: true }).click();
  await expect(field).toHaveValue(
    "Inspect Use MCP tool git/status Use MCP server git ",
  );
});

test("project suggestions attach in place and survive queue edits", async ({
  page,
}) => {
  await openLive(page, "formatted");
  await page.getByRole("button", { name: /Fix the release checklist/ }).click();
  const field = page.getByRole("textbox", { name: "Message", exact: true });
  const options = page.getByRole("listbox", { name: "Project suggestions" });
  await field.fill("Ask person@host about tools.");
  await expect(options).toHaveCount(0);
  await field.fill("Review tomorrow");
  await field.evaluate((input) =>
    (input as HTMLTextAreaElement).setSelectionRange(7, 7),
  );
  await field.pressSequentially("@rel");
  await expect(options.getByRole("option").first()).toContainText(
    "Prepare the changelog",
  );
  await field.press("Enter");
  await expect(field).toHaveValue("Review $release-notes tomorrow");
  await expect(page.locator(".session-token svg")).toHaveCount(1);
  await field.press("Backspace");
  await expect(field).toHaveValue("Review tomorrow");
  await field.fill("Check /release");
  await field.press("Tab");
  await expect(field).toHaveValue("Check $release-notes ");
  await field.pressSequentially("@src/");
  await field.press("ArrowDown");
  await expect(options.getByRole("option", { selected: true })).toHaveText(
    "src/release.ts",
  );
  await field.press("Enter");
  await expect(field).toHaveValue("Check $release-notes @src/release.ts ");
  await field.pressSequentially("@pending");
  await options.getByRole("option", { name: /git\/status/ }).click();
  await expect(field).toHaveValue(
    "Check $release-notes @src/release.ts Use MCP tool git/status ",
  );
  await field.press("Enter");
  await expect(page.getByLabel("Message queue")).toContainText(
    "$release-notes @src/release.ts Use MCP tool git/status",
  );
  await field.press("ArrowUp");
  await expect(page.locator(".session-token")).toHaveCount(3);
  await field.press("Escape");
  await expect(field).toHaveValue("");
});

test("a new session prepares live sharing and can stay local before the first prompt", async ({
  page,
}) => {
  await openLive(page, "owner");
  await page.getByRole("button", { name: "New Canvas" }).first().click();
  const dialog = page.getByRole("dialog");
  // One folder still shows, so the canvas's folder is never a guess.
  await expect(
    dialog.getByRole("combobox", { name: "Working folder" }),
  ).toHaveText("Library");
  const access = dialog.getByRole("radiogroup", {
    name: "Who can see this canvas",
  });
  const team = access.getByRole("radio", { name: "Share with team" });
  const onlyMe = access.getByRole("radio", { name: /Only me/ });
  await expect(team).toBeChecked();
  await team.press("ArrowUp");
  await expect(onlyMe).toBeChecked();
  await expect(onlyMe).toBeFocused();
  await onlyMe.press("ArrowDown");
  await expect(team).toBeChecked();
  await dialog.getByLabel("Canvas name").fill("Shared project review");
  await dialog.getByRole("button", { name: "Create Canvas" }).click();
  // Sharing lives in Canvas settings, not the header.
  await expect(
    page.getByRole("button", { name: "Share", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Canvas settings" }).click();
  const settings = page.getByRole("dialog", { name: "Canvas settings" });
  const who = settings.getByRole("group", { name: "Who can see this" });
  await expect(settings).toContainText("Goes live with your first message");
  await expect(who.getByRole("button", { name: "Team" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  const save = settings.getByRole("button", { name: "Save" });
  await expect(save).toBeDisabled();
  // Nothing changes until Save.
  await who.getByRole("button", { name: "Only me" }).click();
  await expect(settings.getByText("Access")).toHaveCount(0);
  await save.click();
  await expect(settings).toBeHidden();
  await page.getByRole("button", { name: "Canvas settings" }).click();
  await expect(who.getByRole("button", { name: "Only me" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(settings).not.toContainText("Goes live");
  // Each person gets one role; writers start at Can prompt.
  await who.getByRole("button", { name: "Team" }).click();
  await settings.getByRole("combobox", { name: "Mira: Can prompt" }).click();
  await page.getByRole("option", { name: "Can view" }).click();
  await expect(
    settings.getByRole("combobox", { name: "Mira: Can view" }),
  ).toBeVisible();
  await expect(
    settings.getByRole("switch", { name: "Tool previews" }),
  ).not.toBeChecked();
  await save.click();
  await expect(settings).toBeHidden();
});

test("a first visit checks the folder and agents, then creates a canvas", async ({
  page,
}) => {
  await openLive(page, "owner", { claude: false });
  await expect(
    page.getByRole("heading", { name: "Get started with Canvas" }),
  ).toBeVisible();
  await expectListHidden(page);
  const agents = page.getByRole("list", { name: "Agents on this Mac" });
  await expect(agents.getByRole("listitem")).toHaveText([
    /Codex.*Connected/,
    /Claude.*Not installed/,
  ]);
  await page.getByRole("button", { name: "Create Canvas" }).click();
  const dialog = page.getByRole("dialog", { name: "New Canvas" });
  const create = dialog.getByRole("button", { name: "Create Canvas" });
  await expect(create).toBeDisabled();
  await expect(
    dialog
      .getByRole("group", { name: "Local agent" })
      .getByRole("button", { name: "Claude Code" }),
  ).toBeDisabled();
  await dialog.getByLabel("Canvas name").fill("Fix sync retry on wake");
  await create.click();
  await expect(dialog).toBeHidden();
  await expectListShown(page);
  expect(
    await page.evaluate(() => localStorage.getItem("canvas-started:project")),
  ).toBe("1");
});

test("a first visit without an agent cannot create a canvas until one is installed", async ({
  page,
}) => {
  await openLive(page, "owner", { codex: false, claude: false });
  const create = page.getByRole("button", { name: "Create Canvas" });
  await expect(create).toBeDisabled();
  await expect(
    page.getByText("Install Codex or Claude Code to continue."),
  ).toBeVisible();
  await page.evaluate(() => {
    const win = window as unknown as TypingWindow;
    const invoke = win.__TAURI_INTERNALS__.invoke;
    win.__TAURI_INTERNALS__.invoke = async (command, args) =>
      command === "live_command" && args?.action === "agents"
        ? { codex: true, claude: false }
        : invoke(command, args);
    window.dispatchEvent(new Event("focus"));
  });
  await expect(create).toBeEnabled();
});

test("sessions already running on a first visit start collapsed beside the setup", async ({
  page,
}) => {
  await openLive(page, "owner", { running: true });
  await expect(
    page.getByRole("heading", { name: "Get started with Canvas" }),
  ).toBeVisible();
  const group = page.locator(".live-list details");
  await expect(group.locator("summary")).toHaveText("On this Mac · 1");
  await expect(group).not.toHaveAttribute("open");
  await expect(page.locator(".live-option")).toBeHidden();
  await group.locator("summary").focus();
  await page.keyboard.press("Enter");
  await expect(group).toHaveAttribute("open");
  await expect(group.locator("summary")).toHaveText("On this Mac");
  await expect(page.locator(".live-option")).toHaveCount(1);
});

test("the new canvas dialog names the agent that needs sign-in", async ({
  page,
}) => {
  await openLive(page, "owner", {});
  await page.evaluate(() => {
    const win = window as unknown as TypingWindow;
    const invoke = win.__TAURI_INTERNALS__.invoke;
    win.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command === "live_command" && args?.action === "start")
        throw "Sign in to Codex before starting a canvas.";
      return invoke(command, args);
    };
  });
  await page.getByRole("button", { name: "Create Canvas" }).click();
  const dialog = page.getByRole("dialog", { name: "New Canvas" });
  await dialog.getByLabel("Canvas name").fill("Fix sync retry on wake");
  await dialog.getByRole("button", { name: "Create Canvas" }).click();
  await expect(dialog.getByRole("alert")).toHaveText(
    "Sign in to Codex before starting a canvas.",
  );
  await expect(dialog.getByLabel("Canvas name")).toHaveValue(
    "Fix sync retry on wake",
  );
});

test("on Canvas the header button opens and closes the canvas list, not the app sidebar", async ({
  page,
}) => {
  await openLive(page);
  await expectListShown(page);
  await expect(page.getByRole("button", { name: /sidebar/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Collapse canvas list" }).click();
  await expectListHidden(page);
  const expand = page.getByRole("button", { name: "Expand canvas list" });
  await expect(expand).toHaveAttribute("aria-expanded", "false");
  await expand.click();
  await expectListShown(page);
  await expect(page.getByRole("searchbox")).toHaveCount(0);
});

test("a consumer starts private canvases and sees no Share action", async ({
  page,
}) => {
  await openLive(page, "owner", undefined, "consumer");
  await page.getByRole("button", { name: "New Canvas" }).first().click();
  const dialog = page.getByRole("dialog", { name: "New Canvas" });
  const access = dialog.getByRole("radiogroup", {
    name: "Who can see this canvas",
  });
  await expect(access.getByRole("radio", { name: /Only me/ })).toBeChecked();
  await expect(
    access.getByRole("radio", { name: "Share with team" }),
  ).toBeDisabled();
  await expect(dialog).toContainText(
    "You can view team canvases but can’t share in this project.",
  );
  await dialog.getByLabel("Canvas name").fill("Private review");
  await dialog.getByRole("button", { name: "Create Canvas" }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole("button", { name: "Canvas settings" }).click();
  const settings = page.getByRole("dialog", { name: "Canvas settings" });
  await expect(
    settings.getByRole("group", { name: "Who can see this" }),
  ).toHaveCount(0);
  await expect(settings).toContainText("Sharing not allowed");
  await expect(
    settings.getByRole("button", { name: "Close canvas" }),
  ).toBeVisible();
});
