import assert from "node:assert/strict";
import { test } from "node:test";
import { execFile, execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

// This drives a real Claude Code, so it runs only where one is installed.
const claude = (() => {
  try {
    return execFileSync("which", ["claude"], { encoding: "utf8" }).trim();
  } catch {
    return "";
  }
})();

await test(
  "Claude Code installs the plugin folder from a marketplace and finds its skills and server",
  { skip: !claude && "Claude Code is not installed" },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "thencee-claude-install-"));
    try {
      // A marketplace that offers the folder as it is committed. Claude Code
      // keeps its settings and the installed copy in a folder of its own, so
      // the person's own installation is untouched.
      const market = join(directory, "market");
      await mkdir(join(market, ".claude-plugin"), { recursive: true });
      await cp("plugins/thencee", join(market, "thencee"), { recursive: true });
      await writeFile(
        join(market, ".claude-plugin", "marketplace.json"),
        JSON.stringify({
          name: "local-check",
          owner: { name: "Local check" },
          plugins: [{ name: "thencee", source: "./thencee" }],
        }),
      );
      const options = {
        cwd: directory,
        env: { ...process.env, CLAUDE_CONFIG_DIR: join(directory, "config") },
      };
      await run(claude, ["plugin", "marketplace", "add", market], options);
      await run(claude, ["plugin", "install", "thencee@local-check"], options);
      const installed = JSON.parse(
        (await run(claude, ["plugin", "list", "--json"], options)).stdout,
      ).find((plugin: { id: string }) => plugin.id === "thencee@local-check");
      assert.equal(installed.enabled, true);
      assert.deepEqual(installed.mcpServers, {
        thencee: { type: "http", url: "https://mcp.thencee.com/mcp" },
      });
      const details = (
        await run(claude, ["plugin", "details", "thencee@local-check"], options)
      ).stdout;
      assert.match(details, /Skills \(6\)/);
      assert.match(details, /MCP servers \(1\)\s+thencee\b/);
      assert.match(details, /Hooks \(0\)/);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);
