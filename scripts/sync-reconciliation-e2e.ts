// Use two native engines, real Git checkouts, scans, files and SQLite caches.
// The HTTP service is a fixture. The debug probe uses an in-memory Keychain.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";

const binary = resolve(
  process.env.ORKA_TEST_NATIVE_BINARY ??
    "apps/mac/src-tauri/target/debug/portable-workspace-mac",
);
assert.ok(existsSync(binary), "Build the debug desktop before this test");
const hash = (data: string | Buffer) =>
  createHash("sha256").update(data).digest("hex");
const projectId = randomUUID();
const author = randomUUID();
const reader = randomUUID();
const [api, web] = ["api", "web"].map((name) => ({
  id: randomUUID(),
  name,
  remoteKey: hash("orka-remote-v1:github.com/team/" + name),
}));
type Skill = {
  resourceId: string;
  sourceId: string;
  logicalPath: string;
  kind: string;
  files: { path: string; hash: string }[];
};
const feed: { resource: Skill & { revision: number }; conflicts: [] }[] = [];
const blobs = new Map<string, Buffer>();
const downloads: string[] = [];
const unexpected: string[] = [];
let interrupt = false;
let corrupt = false;
async function handle(req: IncomingMessage, res: ServerResponse) {
  const user = req.headers.authorization?.slice(7);
  const url = new URL(req.url!, "http://localhost");
  const path = url.pathname;
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  const bytes = Buffer.concat(chunks);
  function reply(body: unknown, status = 200) {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  }
  if (user !== author && user !== reader) return reply({}, 401);
  if (path === "/v2/projects")
    return reply([
      { id: projectId, name: "Team", role: "member", sources: [api, web] },
    ]);
  if (path === "/v2/projects/capabilities")
    return reply({ sourceRemoteKey: 1 });
  if (path === "/v2/devices/register") return reply({ ok: true });
  if (path === "/v2/devices") return reply([]);
  if (path.startsWith("/v2/blobs/" + projectId + "/")) {
    const key = path.split("/").at(-1)!;
    if (req.method === "PUT" && user === author && key === hash(bytes)) {
      blobs.set(key, bytes);
      return reply({ ok: true });
    }
    if (req.method === "GET" && user === reader && blobs.has(key)) {
      downloads.push(key);
      if (interrupt) {
        interrupt = false;
        return reply({ error: "Interrupted download" }, 503);
      }
      if (corrupt) {
        corrupt = false;
        res.end("damaged bytes");
        return;
      }
      res.end(blobs.get(key));
      return;
    }
  }
  if (path === "/v2/sync/push" && user === author) {
    const { resource } = JSON.parse(bytes.toString()) as { resource: Skill };
    const event = {
      resource: {
        ...resource,
        projectId,
        revision: feed.length + 1,
        owner: author,
        updatedBy: author,
        updatedAt: new Date().toISOString(),
        access: { mode: "read" },
      },
      conflicts: [] as [],
    };
    feed.push(event);
    return reply({ event });
  }
  if (
    path === "/v2/sync/pull" &&
    url.searchParams.get("projectId") === projectId
  ) {
    const cursor = Number(url.searchParams.get("cursor"));
    return reply({
      cursor: feed.length,
      events: feed.slice(cursor),
      policyRevision: 1,
    });
  }
  unexpected.push(
    [user === reader ? "reader" : "author", req.method, path].join(" "),
  );
  reply({}, 404);
}
const server = createServer((req, res) => {
  void handle(req, res).catch((error: unknown) => {
    unexpected.push(String(error));
    res.destroy();
  });
});

const root = await realpath(
  await mkdtemp(join(tmpdir(), "sync-reconciliation-")),
);
await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
const service =
  "http://127.0.0.1:" + (server.address() as { port: number }).port;
const cleanup: (() => Promise<void>)[] = [];

async function device(user: string) {
  const home = join(root, user);
  const env = {
    HOME: home,
    PATH: "/usr/bin:/bin",
    ORKA_TEST_HOME: home,
    CODEX_HOME: join(home, ".codex"),
    CLAUDE_CONFIG_DIR: join(home, ".claude"),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
  };
  await mkdir(home);
  function repo(name: string, remote: string) {
    const path = join(home, name);
    execFileSync("/usr/bin/git", ["init", "-q", path], { env });
    execFileSync(
      "/usr/bin/git",
      [
        "-C",
        path,
        "remote",
        "add",
        "origin",
        "https://github.com/" + remote + ".git",
      ],
      { env },
    );
    return path;
  }
  const checkout = repo("api", user === reader ? "wrong/api" : "team/api");
  const website = repo("web", "team/web");
  const child = spawn(binary, ["--orka-native-test"], {
    cwd: home,
    env,
    stdio: ["pipe", "pipe", "inherit"],
  });
  const closed = new Promise<void>((done) => child.once("close", () => done()));
  cleanup.unshift(async () => {
    child.stdin.end();
    await closed;
  });
  const lines = createInterface({ input: child.stdout })[
    Symbol.asyncIterator
  ]();
  async function call(action: string, input = {}, allowError = false) {
    child.stdin.write(JSON.stringify({ action, projectId, ...input }) + "\n");
    const line = await lines.next();
    assert.ok(!line.done, "Native process exited during " + action);
    const reply = JSON.parse(line.value);
    if (!allowError)
      assert.equal(reply.error, undefined, action + ": " + reply.error);
    return reply;
  }
  await call("setup", {
    user,
    url: service,
    sources: [
      { ...api, path: checkout },
      { ...web, path: website },
    ],
  });
  const cache = join(home, "orka/services", hash(service));
  // Allow SQLite to initialize WAL sidecars on Bun, then restrict the probe to reads.
  const db = new DatabaseSync(join(cache, user, "sync.sqlite"));
  db.exec("PRAGMA query_only=ON");
  cleanup.unshift(async () => db.close());
  const skill = (name: string) =>
    join(home, ".agents/skills", name, "SKILL.md");
  const errors = () => db.prepare("SELECT source, error FROM errors").all();
  return {
    repo,
    checkout,
    website,
    call,
    db,
    cache: join(home, "orka"),
    skill,
    errors,
  };
}

try {
  const a = await device(author);
  const b = await device(reader);
  for (const name of ["api-one", "api-two", "web-one"]) {
    const path = join(
      name.startsWith("api-") ? a.checkout : a.website,
      ".agents/skills",
      name,
      "SKILL.md",
    );
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, name + " v1\n");
  }
  await a.call("sync");
  assert.equal(
    feed.length,
    3,
    JSON.stringify({ unexpected, errors: a.errors() }),
  );
  assert.equal(blobs.size, 3);
  assert.equal(feed.filter((e) => e.resource.sourceId === api.id).length, 2);
  const snapshot = async () =>
    Promise.all(
      ["api-one", "api-two", "web-one"].map(async (name) => {
        const path = b.skill(name);
        const { ino, mtimeMs } = await stat(path);
        return [ino, mtimeMs, await readFile(path, "utf8")];
      }),
    );
  const installedBindings = () =>
    b.db
      .prepare(
        "SELECT count(*) AS n FROM bindings WHERE json_extract(value,'$.globalSkillSourceId')=? AND json_extract(value,'$.globalSkillInstalled')=1",
      )
      .get(api.id)?.n;
  const noApiWrites = async () => {
    assert.equal(installedBindings(), 0);
    assert.deepEqual(await readdir(b.checkout), [".git"]);
    for (const name of ["api-one", "api-two"])
      assert.ok(!existsSync(b.skill(name)));
  };
  interrupt = true;
  const first = await b.call("sync", {}, true);
  assert.match(first.error, /^503: Blob download rejected/);
  assert.equal(interrupt, false, "Expected an interrupted download");
  await noApiWrites();
  await b.call("sync");
  assert.equal(await readFile(b.skill("web-one"), "utf8"), "web-one v1\n");
  await noApiWrites();
  const verifyPaused = async () => {
    const issues = b.errors();
    assert.equal(issues.length, 1, JSON.stringify(issues));
    assert.equal(issues[0].source, projectId + ":source:" + api.id);
    assert.match(String(issues[0].error), /saved Git repository/);
    for (const { resource } of feed) {
      const key = resource.files[0].hash;
      assert.deepEqual(
        await readFile(join(b.cache, "blobs", key)),
        blobs.get(key),
      );
    }
  };
  await verifyPaused();
  assert.equal(downloads.length, 4);
  await writeFile(a.skill("api-one"), "api-one v2\n");
  await a.call("sync");
  assert.equal(feed.length, 4, JSON.stringify(a.errors()));
  await b.call("sync");
  await noApiWrites();
  await verifyPaused();
  const count = downloads.length;
  await b.call("sync");
  await verifyPaused();
  assert.equal(downloads.length, count);

  await b.call("disconnect-source", { sourceId: api.id });
  assert.deepEqual(b.errors(), []);
  await b.call("sync");
  await noApiWrites();
  const corrected = b.repo("correct", "team/api");
  await b.call("connect-sources", { sourceId: api.id, paths: [corrected] });
  await b.call("start-source-sync", { sourceId: api.id });
  await b.call("sync");
  assert.deepEqual(b.errors(), []);
  assert.equal(installedBindings(), 2);
  const installed = await snapshot();
  assert.deepEqual(
    installed.map((row) => row[2]),
    ["api-one v2\n", "api-two v1\n", "web-one v1\n"],
  );
  await b.call("sync");
  assert.deepEqual(await snapshot(), installed);
  assert.equal(downloads.length, count, "Reconnect should use cached bytes");

  await b.call("disconnect-source", { sourceId: api.id });
  await writeFile(a.skill("api-one"), "api-one v3\n");
  await a.call("sync");
  assert.equal(feed.length, 5);
  corrupt = true;
  await b.call("sync");
  assert.equal(corrupt, false);
  assert.deepEqual(
    b.errors().map((row) => [row.source, row.error]),
    [
      [
        projectId + ":cache:" + feed.at(-1)!.resource.resourceId,
        "Downloaded blob failed verification",
      ],
    ],
  );
  assert.deepEqual(await snapshot(), installed);
  await b.call("sync");
  assert.deepEqual(b.errors(), []);
  const afterRetry = downloads.length;
  await b.call("sync");
  assert.equal(downloads.length, afterRetry);
  assert.deepEqual(await snapshot(), installed);
  assert.deepEqual(b.errors(), []);
  const latest = feed.at(-1)!.resource;
  assert.equal(
    b.db
      .prepare(
        "SELECT json_extract(value,'$.revision') AS revision FROM resources WHERE id=?",
      )
      .get(latest.resourceId)?.revision,
    latest.revision,
  );
  const key = latest.files[0].hash;
  assert.deepEqual(await readFile(join(b.cache, "blobs", key)), blobs.get(key));
  assert.deepEqual(a.errors(), []);
  assert.deepEqual(unexpected, []);
  console.log(
    "Two native devices passed interrupted download, folder isolation, cached reconnect and disconnect checks.",
  );
} finally {
  for (const close of cleanup) await close();
  server.close();
  await rm(root, { recursive: true, force: true });
}
