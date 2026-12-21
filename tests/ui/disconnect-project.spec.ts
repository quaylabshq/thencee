import { test, expect } from "./support/test.js";
import { settingsCalls, settingsFixture } from "./fixtures/settings.js";

test("disconnect keeps pending changes on this Mac and reconnect works after the last project", async ({
  page,
}) => {
  const settings = await settingsFixture(page, { queued: true, offline: true });
  const dialog = page.getByRole("dialog", { name: "Disconnect on this Mac?" });
  const confirm = dialog.getByRole("button", {
    name: "Disconnect",
    exact: true,
  });
  await settings
    .getByRole("button", { name: "Disconnect project", exact: true })
    .click();
  await expect(dialog).toContainText("Orka");
  await expect(dialog).toContainText("files and queued changes stay here");
  await expect(dialog).toContainText("Other devices are unaffected");
  await confirm.press("Enter");
  const projectsHeading = settings.getByRole("heading", {
    name: "Projects",
    exact: true,
  });
  await expect(projectsHeading).toBeFocused();
  const active = settings.getByRole("region", { name: "Active projects" });
  const disconnected = settings.getByRole("region", {
    name: "Disconnected on this Mac",
  });
  await expect(active.getByRole("listitem")).toHaveCount(1);
  await expect(active).toContainText("Website");
  await expect(disconnected).toContainText("1 queued change");

  await active.getByRole("button", { name: "Disconnect on this Mac" }).click();
  await expect(dialog).toContainText("Website");
  await confirm.click();
  await expect(active).toHaveCount(0);
  await expect(disconnected.getByRole("listitem")).toHaveCount(2);
  const general = settings.getByRole("button", {
    name: "General",
    exact: true,
  });
  await expect(general).toBeDisabled();
  await disconnected
    .getByRole("listitem")
    .filter({ hasText: "Orka" })
    .getByRole("button", { name: "Reconnect" })
    .click();
  await expect(projectsHeading).toBeFocused();
  await expect(active).toContainText("Orka");
  await expect(disconnected).toContainText("Website");
  await general.click();
  await expect(
    settings.getByRole("group", { name: "Project settings for Orka" }),
  ).toBeVisible();
  const scope = { accountId: "owner", serviceOrigin: "https://test.orka" };
  const actions = (await settingsCalls(page))
    .filter(
      ({ command, args }) =>
        command === "project_command" &&
        !["capabilities", "list"].includes(args.action),
    )
    .map(({ args }) => args);
  expect(actions).toEqual([
    { action: "disconnect", input: { ...scope, projectId: "one" } },
    { action: "disconnect", input: { ...scope, projectId: "two" } },
    { action: "show", input: { ...scope, projectId: "one" } },
  ]);
});

test("a member can cancel, retry a failed disconnect, and keep other projects active", async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 640 });
  const settings = await settingsFixture(page, {
    role: "member",
    long: true,
    queued: true,
    deferDisconnect: true,
    olderService: true,
  });
  const attention = page.getByRole("button", { name: /^Needs you/ });
  await page.keyboard.press("Escape");
  await expect(attention).toBeVisible();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await settings.getByRole("button", { name: "Projects", exact: true }).click();
  const active = settings.getByRole("region", { name: "Active projects" });
  const opener = active
    .getByRole("listitem")
    .filter({ hasText: "Orka" })
    .getByRole("button", { name: "Disconnect on this Mac" });
  const dialog = page.getByRole("dialog", { name: "Disconnect on this Mac?" });
  const confirm = dialog.getByRole("button", {
    name: "Disconnect",
    exact: true,
  });
  await opener.press("Enter");
  await page.keyboard.press("Escape");
  await expect(opener).toBeFocused();
  expect(
    (await settingsCalls(page)).some(
      ({ args }) => args.action === "disconnect",
    ),
  ).toBe(false);
  await opener.click();
  await confirm.click();
  await expect(confirm).toBeDisabled();
  await expect(confirm).toHaveAttribute("aria-busy", "true");
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeDisabled();
  await page.evaluate(() => {
    const controls = (window as any).settingsControls;
    controls.disconnectError =
      "Another operation is in progress. Try again shortly.";
    controls.finishDisconnect();
  });
  await expect(dialog.getByRole("alert")).toContainText("Another operation");
  await expect(confirm).toBeEnabled();
  await expect(confirm).toBeInViewport();
  await page.evaluate(() => {
    (window as any).settingsControls.disconnectError = "";
  });
  await confirm.click();
  await expect(dialog).toHaveCount(0);
  await expect(active).toContainText("Website");
  await expect(
    settings.getByRole("region", { name: "Disconnected on this Mac" }),
  ).toContainText("Orka");
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
  await expect(attention).toHaveCount(0);
});
