// Exercise the Rust adapters against installed executables and loopback inference.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { test } from "node:test";
import { build } from "./build.mjs";
import { fixture } from "./fixture.mjs";

const binaries = { codex: process.argv[2], claude: process.argv[3] };
for (const path of Object.values(binaries)) {
  assert(
    path && isAbsolute(path),
    "Pass two absolute CLI paths. See adapters.md.",
  );
}

function userInputs(entry) {
  return entry.input
    .filter((message) => message.role === "user")
    .flatMap((message) =>
      typeof message.content === "string"
        ? [message.content]
        : message.content
            .map((block) => block.text)
            .filter((text) => text && !text.startsWith("[Image: source: ")),
    );
}

function imageCount(entry) {
  return entry.input
    .filter((message) => message.role === "user")
    .flatMap((message) => message.content)
    .filter((block) =>
      block.type === "input_image"
        ? block.image_url?.startsWith("data:image/jpeg;base64,/9j/")
        : block.type === "image" &&
          block.source?.type === "base64" &&
          block.source.media_type === "image/jpeg" &&
          block.source.data.startsWith("/9j/"),
    ).length;
}

async function exercise(local, streaming) {
  const first = await local.request(0);
  assert(first.tools.includes(streaming ? "Edit" : "exec_command"));
  assert.equal(userInputs(first).at(-1), "probe-one");
  assert.equal(imageCount(first), 1);
  const second = await local.request(1);
  assert.equal(userInputs(second).at(-1), "probe-two");
  assert.equal(imageCount(second), 3);
  assert.match(JSON.stringify(second.input), /probe-one.*probe-two/);
  await first.untilClosed();
  second.release();
  const interrupted = await local.request(2);
  const read = await local.request(3);
  await interrupted.untilClosed();
  read.release();
  const edit = await local.request(4);
  assert.match(JSON.stringify(edit.input), /fixture-body/);
  edit.release();
  (await local.request(5)).release();
  const resumed = await local.request(6);
  assert.match(JSON.stringify(resumed.input), /probe-one.*probe-after/);
  resumed.release();
  const parent = await local.request(7);
  const branch = await local.request(8);
  assert.equal(parent.closed, false);
  assert.match(
    JSON.stringify(branch.input),
    /probe-after.*Reply-7.*probe-branch/,
  );
  assert.doesNotMatch(JSON.stringify(branch.input), /Reply-8/);
  branch.release();
  parent.release();
  const continued = await local.request(9);
  assert.match(
    JSON.stringify(continued.input),
    /probe-running.*Reply-8.*probe-original-next/,
  );
  assert.doesNotMatch(JSON.stringify(continued.input), /probe-branch|Reply-9/);
  continued.release();
}

async function exerciseWorker(local, recoveryFolder) {
  const steps = [0, 1, 1, 2, 2, 3, 4, 4, 5];
  for (const [index, step] of steps.entries()) {
    const req = await local.request(index);
    const context = JSON.stringify(req.input);
    assert(context.includes("probe-worker-" + step));
    assert.equal(context.includes("probe-worker-0"), step < 4);
    if ([1, 2, 4].includes(step)) {
      assert.notEqual(req.model, local.requests[0].model);
      assert.equal(req.effort, step === 2 ? "low" : "high");
    } else {
      assert.equal(req.model, local.requests[0].model);
      assert.equal(req.effort, local.requests[0].effort);
    }
    if ([2, 4, 7].includes(index)) {
      const count = [2, 4, 7].indexOf(index) + 1;
      assert.equal(local.options.reads, count);
      assert(context.includes("synthetic-read-" + count));
    }
    req.release();
  }
  if (recoveryFolder) {
    const initial = await local.request(9);
    assert(initial.tools.includes("exec_command"));
    initial.release();
    const held = await local.request(10);
    assert(JSON.stringify(held.input).includes("synthetic-read-4"));
    await writeFile(join(recoveryFolder, "received-result"), "");
    await held.untilClosed();
    const resumed = await local.request(11);
    const context = JSON.stringify(resumed.input);
    assert(context.includes("probe-conclude"));
    assert(context.includes("synthetic-read-4"));
    assert.equal(context.split("probe-recovery").length, 2);
    assert.deepEqual(
      resumed.tools.filter((name) => /shell|exec|stdin|patch/.test(name)),
      [],
    );
    resumed.release();
  }
}

const workers = process.argv[4] === "--workers";
const executable = (workers && process.argv[5]) || (await build());
for (const [tool, binary] of Object.entries(binaries)) {
  for (const access of workers ? ["worker"] : ["normal", "full"]) {
    void test(
      tool + " isolated adapter with " + access + " access",
      async () => {
        const root = await realpath(await mkdtemp("/tmp/room-"));
        const local = await fixture();
        let child;
        try {
          const cwd = join(root, "workspace");
          const home = join(root, "home");
          const bin = join(home, ".local/bin");
          const env = {
            HOME: home,
            TMPDIR: join(root, "tmp"),
            PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin",
            ORKA_TEST_HOME: home,
            TEST_PROVIDER: tool,
            TEST_ACCESS: access,
            CODEX_HOME: join(home, "rpc"),
            CLAUDE_CONFIG_DIR: join(home, "stream"),
            ANTHROPIC_BASE_URL: local.origin,
            ANTHROPIC_API_KEY: "local-fixture",
          };
          for (const path of [
            cwd,
            bin,
            env.TMPDIR,
            env.CODEX_HOME,
            env.CLAUDE_CONFIG_DIR,
          ]) {
            await mkdir(path, { recursive: true });
          }
          await symlink(binary, join(bin, tool));
          const file = join(cwd, "fixture.txt");
          await writeFile(file, "fixture-body");
          local.options.steps = {
            3: { readFile: file },
            4: { editFile: file, requestAccess: access === "normal" },
          };
          if (workers) {
            local.options.readPath = "/pulls/631";
            const command =
              "/usr/bin/curl -fsS --max-time 3 " +
              local.origin +
              local.options.readPath;
            local.options.steps = Object.fromEntries(
              [1, 3, 5, 6, 8, 9].map((i) => [
                i,
                { command, requestAccess: i === 5 || i === 8 },
              ]),
            );
          }
          if (access !== "normal") {
            await writeFile(
              join(env.CLAUDE_CONFIG_DIR, "settings.json"),
              JSON.stringify({
                permissions: { defaultMode: "bypassPermissions" },
              }),
            );
          }
          await writeFile(
            join(env.CODEX_HOME, "config.toml"),
            `model_provider = "fixture"
model = "gpt-5.4"
sandbox_mode = "${access === "normal" ? "read-only" : "danger-full-access"}"
approval_policy = "${access === "normal" ? "on-request" : "never"}"
check_for_update_on_startup = false
[model_providers.fixture]
name = "Local fixture"
base_url = "${local.origin}/v1"
wire_api = "responses"
supports_websockets = false
request_max_retries = 0
stream_max_retries = 0
[analytics]
enabled = false
[mcp_servers.unused]
command = "disabled-fixture-integration"
`,
          );
          child = spawn(
            executable,
            [
              workers
                ? "live_runtime::worker_approval_tests::installed_worker_approval_modes"
                : "live_runtime::tests::exercise_local_adapters",
              "--ignored",
              "--exact",
              "--nocapture",
            ],
            { env, cwd, stdio: "inherit", timeout: 60000 },
          );
          const result = once(child, "close").then(([code]) => {
            assert.equal(code, 0, "Native adapter test failed");
          });
          await Promise.all([
            result,
            workers
              ? exerciseWorker(local, tool === "codex" ? cwd : null)
              : exercise(local, tool === "claude"),
          ]);
          if (workers) {
            assert.equal(local.options.reads, tool === "codex" ? 4 : 3);
            assert.equal(local.requests.length, tool === "codex" ? 12 : 9);
          }
        } finally {
          if (child && child.exitCode === null && child.signalCode === null) {
            child.kill();
            await once(child, "close");
          }
          local.close();
          await rm(root, { recursive: true, force: true, maxRetries: 3 });
        }
      },
    );
  }
}
