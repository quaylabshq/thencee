import { expect, test } from "./support/test.js";
import { openReply, photo } from "./fixtures/live.js";

const screenshot =
  "[![Dashboard](<file:///workspace/checkout/report chart.png>)](report.png)";
const png = "data:image/png;base64," + photo.buffer.toString("base64");

test("a local screenshot loads on demand, retries and opens with the keyboard", async ({
  page,
}) => {
  const requests: Record<string, unknown>[] = [];
  let resolveImage!: (url: string) => void;
  const pending = new Promise<string>((resolve) => {
    resolveImage = resolve;
  });
  await openReply(page, screenshot, {
    earlier: 15,
    image: async (request) => {
      requests.push(request);
      if (requests.length === 1) throw new Error("File unavailable");
      return pending;
    },
  });
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.getByText("Loading Dashboard…")).toBeVisible();
  await expect.poll(() => requests.length).toBe(2);
  expect(requests[1]).toMatchObject({
    localId: "personal",
    projectId: "project",
    text: screenshot,
    position: 15,
    src: "file:///workspace/checkout/report%20chart.png",
  });
  const url = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 1600;
    canvas.height = 1080;
    return canvas.toDataURL();
  });
  resolveImage(url);
  const preview = page.getByRole("button", {
    name: "Preview image: Dashboard",
  });
  await expect(preview.locator("img")).toHaveJSProperty("naturalWidth", 1600);
  await expect(preview).toBeInViewport({ ratio: 0.9 });
  await preview.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Dashboard" });
  await dialog.getByRole("button", { name: "Actual size" }).press("Enter");
  await expect
    .poll(async () => (await dialog.locator("img").boundingBox())?.width)
    .toBe(1600);
  await page.keyboard.press("Escape");
  await expect(preview).toBeFocused();
  expect(requests).toHaveLength(2);
});

test("a teammate's paths never cause project reads and remote images need a click", async ({
  page,
}) => {
  const reads: unknown[] = [];
  page.on("request", (request) => {
    if (request.url().includes("example.invalid")) reads.push(request.url());
  });
  await openReply(
    page,
    [
      screenshot,
      "![Remote](https://example.invalid/chart.png)",
      `![Embedded](${png})`,
    ].join("\n\n"),
    {
      team: true,
      image: async (value) => {
        if (value.src !== png || value.localId || value.text) reads.push(value);
        return png;
      },
    },
  );
  await expect(page.getByText("Dashboard · Image unavailable")).toBeVisible();
  await expect(page.getByRole("link", { name: "Remote" })).toHaveAttribute(
    "href",
    "https://example.invalid/chart.png",
  );
  await expect(page.getByRole("img", { name: "Embedded" })).toHaveJSProperty(
    "naturalWidth",
    1,
  );
  expect(reads).toEqual([]);
});

test("completed replies render diagrams, highlighted code, math and isolated interface previews", async ({
  page,
}) => {
  await page.setViewportSize({ width: 880, height: 660 });
  const requests: string[] = [];
  // Request events also report CSS loads blocked by the frame policy.
  await page.route("https://example.invalid/**", (route) => {
    requests.push(route.request().url());
    return route.abort();
  });
  await openReply(
    page,
    [
      "A total of $x^2$ requests.",
      "$$\n\\frac{a}{b}\n$$",
      "```ts\nconst result = 42;\n```",
      "```mermaid\nflowchart LR\n A --> B\n```",
      "```svg\n<svg xmlns='http://www.w3.org/2000/svg' width='100' height='20'><rect width='80' height='10'/></svg>\n```",
      "```html",
      "<style>body {background-image:url(https://example.invalid/tracker)}</style>",
      "<meta http-equiv=refresh content='0;url=https://example.invalid/redirect'>",
      "<script>document.body.remove()</script><img src='https://example.invalid/img'>",
      "<button onclick='alert(1)'>Review changes</button>",
      "```",
    ].join("\n\n"),
  );
  const transcript = page.locator(".live-transcript");
  await expect(transcript.locator("math")).toHaveCount(2);
  await expect(
    transcript.locator("code.language-ts span").first(),
  ).toBeAttached();
  await expect(
    transcript.getByRole("img", { name: "Mermaid diagram" }).locator("svg"),
  ).toBeVisible();
  await expect(
    transcript.getByRole("img", { name: "SVG preview" }),
  ).toHaveJSProperty("naturalWidth", 100);
  const frame = transcript.locator('iframe[title="HTML preview"]');
  await expect(frame).toHaveAttribute("sandbox", "");
  await expect(
    frame.contentFrame().getByRole("button", { name: "Review changes" }),
  ).toBeVisible();
  await expect(
    frame.contentFrame().locator("img,script,[onclick]"),
  ).toHaveCount(0);
  expect(requests).toEqual([]);
  expect(
    await transcript.evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBe(0);
  await transcript.getByRole("button", { name: "Show code" }).last().click();
  await expect(transcript.locator("code.language-html")).toContainText(
    "<script>document.body.remove()",
  );
  await expect(frame).toHaveCount(0);
  await transcript
    .getByRole("button", { name: "Preview", exact: true })
    .click();
  await expect(frame).toBeVisible();
});

test("showing a long source keeps its header and first lines in view", async ({
  page,
}) => {
  const lines = Array.from({ length: 100 }, (_, i) => `<p>Row ${i}</p>`);
  await openReply(page, ["```html", ...lines, "```"].join("\n"), {
    earlier: 10,
  });
  await expect(page.locator('iframe[title="HTML preview"]')).toBeInViewport({
    ratio: 0.9,
  });
  const toggle = page.getByRole("button", { name: "Show code" });
  await expect(toggle).toBeInViewport();
  const start = (await toggle.boundingBox())!.y;
  await toggle.press("Enter");
  const source = page.locator("code.language-html");
  await expect(source.locator("span").first()).toBeAttached();
  const preview = page.getByRole("button", { name: "Preview", exact: true });
  await expect(preview).toBeFocused();
  await expect(preview).toBeInViewport();
  await expect(source.locator("span").first()).toBeInViewport();
  expect(Math.abs((await preview.boundingBox())!.y - start)).toBeLessThan(4);
  await preview.click();
  await expect(toggle).toBeInViewport();
});

test("loading an image below the viewport does not pull a reader away from earlier turns", async ({
  page,
}) => {
  let resolveImage!: (url: string) => void;
  const pending = new Promise<string>((resolve) => {
    resolveImage = resolve;
  });
  let started = false;
  await openReply(page, screenshot, {
    earlier: 20,
    image: () => {
      started = true;
      return pending;
    },
  });
  await expect.poll(() => started).toBe(true);
  const transcript = page.locator(".live-transcript");
  await transcript.evaluate((el) => el.scrollTo(0, 0));
  const first = page.getByText("Review step 1", { exact: true });
  await expect(first).toBeInViewport();
  const url = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 1200;
    canvas.height = 800;
    return canvas.toDataURL();
  });
  resolveImage(url);
  await expect(page.getByRole("img", { name: "Dashboard" })).toHaveJSProperty(
    "naturalWidth",
    1200,
  );
  await expect(first).toBeInViewport();
  await transcript.evaluate((el) => el.scrollTo(0, el.scrollHeight));
  const image = page.getByRole("img", { name: "Dashboard" });
  await expect(image).toBeInViewport({ ratio: 0.9 });
  await transcript.evaluate((el) => el.scrollBy(0, -200));
  await expect(image).not.toBeInViewport({ ratio: 0.9 });
  await page.setViewportSize({ width: 1160, height: 740 });
  await expect
    .poll(() =>
      transcript.evaluate(
        (el) => el.scrollHeight - el.clientHeight - el.scrollTop,
      ),
    )
    .toBeGreaterThan(100);
});
