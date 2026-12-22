import { expect, test, type Page } from "./support/test.js";
import { openLive } from "./fixtures/live.js";
import type { LibraryWindow } from "./fixtures/resource-library.js";
import type {
  Local,
  Snapshot,
} from "../../apps/mac/src/components/sessions/live/session.js";

type Fault =
  | "list"
  | "read"
  | "cursor"
  | "pending"
  | "agentClosed"
  | "noteDrop"
  | "late"
  | "offline"
  | "ended"
  | "revoked"
  | "denied"
  | "warning"
  | "expired"
  | "expiredPrompt"
  | "expiredWatchOnly"
  | "receipt"
  | "disconnectDuringSend"
  | "none";
type TestWindow = LibraryWindow & {
  __TAURI_INTERNALS__: {
    invoke: (
      command: string,
      args?: { action?: string; input?: { cursor?: number; id?: string } },
    ) => Promise<unknown>;
  };
  fault: Fault;
  reads: number[];
  cursor: number;
  writes: string[];
  noteAttempts: unknown[];
  queueIds: string[];
  release?: () => void;
};

async function working(
  page: Page,
  mode: "shared" | "team" | "queue" = "shared",
  startDisconnected = false,
) {
  await openLive(page, mode);
  await page.evaluate(() => {
    const w = window as unknown as TestWindow;
    const bridge = w.__TAURI_INTERNALS__;
    const invoke = bridge.invoke;
    const timeout = {
      kind: "connection",
      message:
        "Canvas connection timed out. Check the latest state before retrying.",
    };
    w.reads = [];
    w.writes = [];
    w.noteAttempts = [];
    w.queueIds = [];
    w.fault = "none";
    bridge.invoke = async (command, args) => {
      if (
        command === "live_command" &&
        args?.action === "queue" &&
        args.input?.id
      ) {
        const id = args.input.id;
        const queued = w.queueIds.includes(id);
        w.queueIds.push(id);
        if (queued) return {};
      }
      if (command === "live_command" && args?.action === "note") {
        w.noteAttempts.push(args.input);
        if (w.fault === "noteDrop") {
          w.fault = "read";
          throw timeout;
        }
      }
      const result = await invoke(command, args);
      if (command !== "live_command") return result;
      const action = args?.action;
      if (action === "list" && w.fault === "list") throw timeout;
      if (action === "read") {
        w.reads.push(args?.input?.cursor ?? 0);
        if (w.fault === "read") throw timeout;
        if (w.fault === "cursor" && args?.input?.cursor) {
          w.fault = "none";
          throw { kind: "cursor", message: "Refresh the live session" };
        }
        if (w.fault === "denied") throw "403: Access revoked";
        if (w.fault === "late")
          await new Promise<void>((resolve) => {
            w.release = resolve;
          });
        const { room, commands } = result as Snapshot;
        const watchOnly = w.fault === "expiredWatchOnly";
        if (watchOnly) room.canPrompt = false;
        if (w.fault === "expiredPrompt" || watchOnly) {
          commands.push({
            id: "old-prompt",
            revision: 2,
            status: "expired",
            authorId: watchOnly ? "teammate" : "user",
            authorName: watchOnly ? "Morgan" : "Alex",
            text: "Review the release notes",
          });
        }
        w.cursor = (result as Snapshot).cursor;
        if (w.fault === "offline" || w.fault === "ended") room.state = w.fault;
        if (["offline", "ended", "revoked"].includes(w.fault))
          room.canPrompt = false;
      }
      if (action === "local") {
        const host = result as Local;
        for (const message of host.messages) {
          delete message.authorName;
          delete message.authorId;
        }
        if (w.fault === "pending" || w.fault === "agentClosed") {
          host.roomId = "";
          host.state = w.fault === "pending" ? "working" : "offline";
          delete host.turnId;
        }
        if (w.fault === "warning" || w.fault === "expired") {
          host.turnId = "active";
          host.messages.push({
            role: "assistant",
            text: "Still running locally",
          });
          if (w.fault === "expired") host.roomId = "";
          else host.reconnecting = true;
        }
      }
      if (
        action &&
        [
          "queue",
          "send",
          "local-queue",
          "edit",
          "local-edit",
          "cancel",
          "steer",
          "note",
        ].includes(action)
      ) {
        w.writes.push(action);
        if (w.fault === "disconnectDuringSend") {
          w.library.emitLiveChange("lost");
          throw timeout;
        }
        if (w.fault === "receipt") {
          w.fault = "read";
          throw timeout;
        }
      }
      return result;
    };
  });
  const row = page
    .getByRole("button", {
      name:
        mode === "team" ? /Fix the release checklist/ : /Review the migration/,
    })
    .first();
  await expect(row).toBeVisible();
  if (startDisconnected) {
    await change(page, "none", "lost");
    await expect(
      page.getByText("Reconnecting…", { exact: true }),
    ).toBeVisible();
  }
  await row.click();
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  await input.fill("Keep this draft");
  await input.evaluate((node: HTMLTextAreaElement) =>
    node.setSelectionRange(5, 9),
  );
  const status = page
    .locator(".session-foot")
    .filter({ hasText: "Reconnecting…" });
  const send = page.locator(".session-editor [type=submit]");
  return { input, status, send };
}

function change(
  page: Page,
  fault: Fault,
  event: "lost" | "team" | "local" | "unavailable" = "team",
) {
  return page.evaluate(
    ({ fault, event }) => {
      const w = window as unknown as TestWindow;
      w.fault = fault;
      w.library.emitLiveChange(event);
    },
    { fault, event },
  );
}

for (const mode of ["shared", "team"] as const) {
  test(
    "a running " +
      mode +
      " Canvas keeps the focused editor across stream interruptions",
    async ({ page }) => {
      const { input, status, send } = await working(page, mode);
      const position = await input.boundingBox();
      await page.clock.install();
      for (const seconds of [1, 5, 15, 60]) {
        await change(page, "none", "lost");
        await expect(status).toBeVisible();
        await page.clock.fastForward(seconds * 1000);
        expect(await input.boundingBox()).toEqual(position);
        await expect(input).toBeFocused();
        await expect(input).toHaveValue("Keep this draft");
        expect(
          await input.evaluate((el: HTMLTextAreaElement) => [
            el.selectionStart,
            el.selectionEnd,
          ]),
        ).toEqual([5, 9]);
        await expect(send).toBeDisabled();
        await input.press("Enter");
        await input.press("Meta+Enter");
        await change(page, "none");
        await expect(status).toHaveCount(0);
        await expect(send).toBeEnabled();
        await expect(input).toBeFocused();
      }
      expect(
        await page.evaluate(() => (window as unknown as TestWindow).writes),
      ).toEqual([]);
      await input.press("Enter");
      await expect(input).toHaveValue("");
      expect(
        await page.evaluate(() => (window as unknown as TestWindow).writes),
      ).toEqual(["queue"]);
    },
  );

  test(
    "a timed out " +
      mode +
      " read recovers without another event and keeps its cursor",
    async ({ page }) => {
      const { input, status, send } = await working(page, mode);
      await change(page, "read");
      await expect(status).toBeVisible();
      await expect(send).toBeDisabled();
      await expect(page.getByText("Watch only")).toHaveCount(0);
      await expect(page.getByText(/Canvas connection timed out/)).toHaveCount(
        0,
      );
      await input.pressSequentially("my");
      await expect(input).toHaveValue("Keep my draft");
      await page.evaluate(() => {
        (window as unknown as TestWindow).fault = "none";
      });
      await expect(status).toHaveCount(0);
      await expect(input).toBeFocused();
      await expect(send).toBeEnabled();
      const reads = await page.evaluate(
        () => (window as unknown as TestWindow).reads,
      );
      expect(reads.slice(-2)).toEqual([3, 3]);
    },
  );
}

test("the queue tucks behind the composer and stands alone in Watch only", async ({
  page,
}) => {
  const { input } = await working(page, "team");
  const editor = page.locator(".session-editor");
  const box = await editor.boundingBox();
  // Sample the top padding where a translucent editor would show the tray.
  const fill = () =>
    page.screenshot({
      clip: { x: box!.x + box!.width / 2, y: box!.y + 3, width: 8, height: 2 },
    });
  const empty = await fill();
  await input.press("Enter");
  const queue = page.getByLabel("Message queue");
  await expect(queue).toContainText("Keep this draft");
  expect(await editor.boundingBox()).toEqual(box);
  const tray = page.locator(".session-tray");
  const attached = await tray.boundingBox();
  const rows = await queue.boundingBox();
  expect(attached!.y + attached!.height).toBeGreaterThan(box!.y);
  expect(rows!.y + rows!.height).toBeLessThanOrEqual(box!.y);
  expect(await fill()).toEqual(empty);

  await change(page, "revoked");
  const notice = page.getByText("Watch only", { exact: true });
  await expect(notice).toBeVisible();
  await expect(editor).toHaveCount(0);
  const standalone = await tray.boundingBox();
  const label = await notice.boundingBox();
  expect(standalone!.y + standalone!.height).toBeLessThan(label!.y);
});

test("the owner can remove an expired prompt without disturbing the queue or draft", async ({
  page,
}) => {
  const { input } = await working(page);
  await input.press("Enter");
  const queue = page.getByLabel("Message queue");
  await expect(queue).toContainText("Keep this draft");
  await input.fill("Another draft");
  await change(page, "expiredPrompt");
  const expired = queue.getByRole("listitem").filter({ hasText: "expired" });
  const options = expired.getByRole("button", { name: "Prompt options" });
  const before = await expired.boundingBox();
  await options.click();
  const remove = page.getByRole("menuitem", { name: "Remove from my view" });
  await expect(remove).toBeVisible();
  expect(await expired.boundingBox()).toEqual(before);
  expect((await remove.boundingBox())!.y).toBeLessThan(before!.y);
  await page.keyboard.press("Escape");
  await expect(options).toBeFocused();
  await expired.getByRole("button", { name: /View prompt/ }).click();
  await options.click();
  await remove.click({ delay: 200 });
  await expect(expired).toHaveCount(0);
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("Another draft");
  await expect(queue).toContainText("Keep this draft");
  expect(
    await page.evaluate(() => (window as unknown as TestWindow).writes),
  ).toEqual(["queue"]);

  const reopened = await working(page);
  await change(page, "expiredPrompt");
  await reopened.input.press("Enter");
  await expect(queue).toContainText("Keep this draft");
  await expect(expired).toHaveCount(0);
});

test("a watch-only owner can dismiss a teammate’s expired prompt without a composer", async ({
  page,
}) => {
  const { input } = await working(page);
  await change(page, "expiredWatchOnly");
  await expect(input).toHaveCount(0);
  const queue = page.getByLabel("Message queue");
  await queue.getByRole("button", { name: "Prompt options" }).press("Enter");
  await page
    .getByRole("menuitem", { name: "Remove from my view" })
    .press("Enter");
  await expect(queue).toHaveCount(0);
  await expect(
    page.getByRole("region", { name: "Review the migration" }),
  ).toBeFocused();
});

test("a non-owner can reuse their expired text but cannot remove the row", async ({
  page,
}) => {
  const { input } = await working(page, "team");
  await input.clear();
  await change(page, "expiredPrompt");
  const queue = page.getByLabel("Message queue");
  await queue.getByRole("button", { name: "Prompt options" }).click();
  await expect(
    page.getByRole("menuitem", { name: "Remove from my view" }),
  ).toHaveCount(0);
  await queue.getByRole("button", { name: "Use text as draft" }).click();
  await expect(input).toHaveValue("Review the release notes");
});

test("an old response cannot reenable sends before a fresh permission check", async ({
  page,
}) => {
  const { input, status, send } = await working(page, "team");
  await change(page, "late");
  await expect
    .poll(() =>
      page.evaluate(() => !!(window as unknown as TestWindow).release),
    )
    .toBe(true);
  await change(page, "none", "lost");
  await expect(status).toBeVisible();
  await page.evaluate(() => (window as unknown as TestWindow).release?.());
  await change(page, "late");
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as TestWindow).reads.length),
    )
    .toBeGreaterThanOrEqual(3);
  await expect(send).toBeDisabled();
  await expect(input).toBeFocused();
  await page.evaluate(() => {
    const w = window as unknown as TestWindow;
    w.fault = "revoked";
    w.release?.();
  });
  await expect(page.getByText("Watch only", { exact: true })).toBeVisible();
  await expect(input).toHaveCount(0);
  await change(page, "none", "lost");
  await expect(page.getByText("Reconnecting…", { exact: true })).toBeVisible();
  await expect(input).toHaveCount(0);
  await change(page, "denied");
  await expect(page.getByText("403: Access revoked")).toBeVisible();
  await expect(page.locator(".live-message")).toHaveCount(0);
});

test("a refused subscription rechecks access and clears the cached room", async ({
  page,
}) => {
  const { status, send } = await working(page, "team");
  await change(page, "none", "lost");
  await expect(status).toBeVisible();
  await expect(send).toBeDisabled();
  await change(page, "denied", "unavailable");
  await expect(page.getByText("403: Access revoked")).toBeVisible();
  await expect(page.locator(".live-message")).toHaveCount(0);
  await expect(send).toHaveCount(0);
});

test("a sender can keep drafting while the host is offline and copy a draft after expiry", async ({
  page,
}) => {
  const { input, status, send } = await working(page, "team");
  await change(page, "offline");
  await expect(status).toBeVisible();
  await expect(send).toBeDisabled();
  await expect(input).toBeFocused();
  await change(page, "none");
  await expect(send).toBeEnabled();
  await change(page, "ended");
  await expect(page.getByText(/Sharing ended. You can copy/)).toBeVisible();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("Keep this draft");
  await expect(send).toBeDisabled();
});

test("host output advances through a failed publish and local control survives sharing expiry", async ({
  page,
}) => {
  const { input, status, send } = await working(page);
  await change(page, "warning", "local");
  await expect(status).toBeVisible();
  await expect(page.getByText("Still running locally")).toBeVisible();
  await expect(send).toBeDisabled();
  await expect(input).toBeFocused();
  await change(page, "pending", "local");
  await expect(status).toHaveCount(0);
  await expect(input).toBeFocused();
  await expect(send).toBeDisabled();
  await change(page, "expired", "local");
  await expect(input).toBeFocused();
  await expect(send).toBeEnabled();
  await expect(page.getByText("Still running locally")).toBeVisible();
  expect(
    await page.evaluate(() => (window as unknown as TestWindow).writes),
  ).toEqual([]);
});

test("a directory failure leaves the current room available", async ({
  page,
}) => {
  const { input, send } = await working(page);
  await change(page, "list");
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as TestWindow).reads.length),
    )
    .toBeGreaterThan(1);
  await expect(input).toBeFocused();
  await expect(send).toBeEnabled();
});

test("a lost queue acknowledgement never replays the write", async ({
  page,
}) => {
  const { input, status } = await working(page);
  await page.evaluate(() => {
    (window as unknown as TestWindow).fault = "receipt";
  });
  await input.press("Enter");
  await expect(status).toBeVisible();
  await expect(page.getByText(/Couldn’t confirm the change/)).toBeVisible();
  await input.press("Enter");
  await change(page, "none");
  await expect(status).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Edit Keep this draft" }),
  ).toBeVisible();
  expect(
    await page.evaluate(() => (window as unknown as TestWindow).writes),
  ).toEqual(["queue"]);
});

test("a private Canvas stays usable through a team disconnect", async ({
  page,
}) => {
  const { input, status, send } = await working(page, "queue");
  await change(page, "none", "lost");
  await expect(status).toHaveCount(0);
  await expect(input).toBeFocused();
  await expect(send).toBeEnabled();
});

test("a cursor conflict reloads the room without replacing the draft", async ({
  page,
}) => {
  const { input, send } = await working(page, "team");
  await change(page, "cursor");
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as TestWindow).reads.slice(-2)),
    )
    .toEqual([3, 0]);
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("Keep this draft");
  await expect(send).toBeEnabled();
});

test("a dropped stream cancels a pending retry and retains attachments at compact width", async ({
  page,
}) => {
  const { input, status, send } = await working(page, "team");
  await page.locator(".session-editor input[type=file]").setInputFiles({
    name: "notes.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("A local note"),
  });
  const attachment = page.getByRole("button", { name: "Remove notes.txt" });
  await expect(attachment).toBeVisible();
  await page.clock.install();
  await change(page, "read");
  await expect(status).toBeVisible();
  await change(page, "none", "lost");
  const count = () =>
    page.evaluate(() => (window as unknown as TestWindow).reads.length);
  const before = await count();
  await page.setViewportSize({ width: 870, height: 620 });
  await expect(
    page.getByRole("button", { name: /Review the migration/ }),
  ).toBeHidden();
  await page.clock.fastForward(16000);
  expect(await count()).toBe(before);
  await expect(input).toBeFocused();
  await expect(attachment).toBeVisible();
  await expect(status).toBeInViewport();
  await expect(send).toBeDisabled();
  await change(page, "none");
  await expect(send).toBeEnabled();
  await expect(attachment).toBeVisible();
});

test("a disconnect during submission holds sends through the next access check", async ({
  page,
}) => {
  const { input, status, send } = await working(page, "team");
  await page.evaluate(() => {
    (window as unknown as TestWindow).fault = "disconnectDuringSend";
  });
  await input.press("Enter");
  await expect(status).toBeVisible();
  await expect(page.getByText(/Couldn’t confirm the change/)).toBeVisible();
  await input.fill("A new unsent draft");
  await change(page, "late");
  await expect
    .poll(() =>
      page.evaluate(() => !!(window as unknown as TestWindow).release),
    )
    .toBe(true);
  await expect(send).toBeDisabled();
  await input.press("Enter");
  await page.evaluate(() => (window as unknown as TestWindow).release?.());
  await expect(send).toBeEnabled();
  await expect(input).toHaveValue("A new unsent draft");
  expect(
    await page.evaluate(() => (window as unknown as TestWindow).writes),
  ).toEqual(["queue"]);
});

test("an expired shared edit never targets the private queue", async ({
  page,
}) => {
  const { input, status, send } = await working(page);
  await input.press("Enter");
  await expect(input).toHaveValue("");
  await page.getByRole("button", { name: "Edit Keep this draft" }).click();
  await input.fill("Edited while sharing");
  await change(page, "warning", "local");
  await expect(status).toBeVisible();
  await expect(send).toBeDisabled();
  await change(page, "expired", "local");
  await expect(page.getByText(/Sharing ended. You can copy/)).toBeVisible();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("Edited while sharing");
  await expect(send).toBeDisabled();
  await input.press("Enter");
  await input.press("Escape");
  await input.fill("Continue locally");
  await expect(send).toBeEnabled();
  expect(
    await page.evaluate(() => (window as unknown as TestWindow).writes),
  ).toEqual(["queue"]);
});

test("a disconnected local agent leaves the draft available to copy", async ({
  page,
}) => {
  const { input, send } = await working(page);
  await change(page, "agentClosed", "local");
  await expect(
    page.getByText(/Local session disconnected. You can copy/),
  ).toBeVisible();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("Keep this draft");
  await expect(send).toBeDisabled();
});

test("a room opened during a stream outage waits for a fresh grant", async ({
  page,
}) => {
  const { send, input, status } = await working(page, "team", true);
  await expect(status).toBeVisible();
  await change(page, "late");
  await expect
    .poll(() =>
      page.evaluate(() => !!(window as unknown as TestWindow).release),
    )
    .toBe(true);
  await expect(send).toBeDisabled();
  await expect(status).toBeVisible();
  await expect(input).toBeFocused();
  await page.evaluate(() => (window as unknown as TestWindow).release?.());
  await expect(send).toBeEnabled();
});
test("host keeps teammate attribution alongside unpublished output", async ({
  page,
}) => {
  await working(page);
  const author = page
    .getByRole("article")
    .filter({ hasText: "Include the migration notes" })
    .locator(".live-author");
  await expect(author).toContainText("Avery");
  await change(page, "warning", "local");
  await expect(page.getByText("Still running locally")).toBeVisible();
  await expect(author).toContainText("Avery");
});
test("a note retry keeps the draft and reuses the submission after a disconnect", async ({
  page,
}) => {
  const { status } = await working(page, "team");
  await page.getByRole("button", { name: "Notes" }).click();
  const note = page.getByRole("textbox", { name: "Note", exact: true });
  await note.fill("Please verify release notes");
  const cursor = await page.evaluate(() => {
    const w = window as unknown as TestWindow;
    w.fault = "noteDrop";
    return w.cursor;
  });
  await note.press("Enter");
  await expect(status).toBeVisible();
  await expect(note).toHaveValue("Please verify release notes");
  await note.press("Enter");
  await change(page, "none");
  await expect(status).toHaveCount(0);
  await note.press("Enter");
  await expect(note).toHaveValue("");
  const attempts = await page.evaluate(
    () => (window as unknown as TestWindow).noteAttempts,
  );
  expect(attempts).toHaveLength(2);
  expect(attempts[0]).toMatchObject({ position: cursor - 1 });
  expect(attempts[1]).toEqual(attempts[0]);
});

test("retrying Send as prompt after a lost confirmation queues the saved note once", async ({
  page,
}) => {
  const { status } = await working(page, "team");
  await page.getByRole("button", { name: "Notes" }).click();
  const draft = page.getByRole("textbox", { name: "Note", exact: true });
  await draft.fill("Check version numbers");
  await draft.press("Enter");
  const note = page
    .getByRole("complementary", { name: "Notes" })
    .getByRole("listitem")
    .filter({ hasText: "Check version numbers" });
  const send = note.getByRole("button", { name: "Send as prompt" });
  await note.hover();
  await page.evaluate(() => {
    (window as unknown as TestWindow).fault = "receipt";
  });
  await send.click();
  await expect(status).toBeVisible();
  await change(page, "none");
  await expect(status).toHaveCount(0);
  await expect(page.getByLabel("Message queue")).toContainText(
    "Check version numbers",
  );
  await note.hover();
  await send.click();
  await expect(note).toContainText("Sent as prompt by");
  const ids = await page.evaluate(
    () => (window as unknown as TestWindow).queueIds,
  );
  expect(ids).toHaveLength(2);
  expect(ids[1]).toEqual(ids[0]);
});
