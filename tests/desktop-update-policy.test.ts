import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync, sign, verify } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

void test("desktop publisher promotes, renews and permanently withdraws signed releases", () => {
  const directory = mkdtempSync(join(tmpdir(), "orka-update-publisher-"));
  try {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const env = {
      ...process.env,
      ORKA_UPDATE_SIGNING_KEY: privateKey
        .export({ type: "pkcs8", format: "pem" })
        .toString(),
      ORKA_UPDATE_PUBLIC_KEY: Buffer.from(
        publicKey.export({ format: "jwk" }).x!,
        "base64url",
      ).toString("base64"),
    };
    const previous = join(directory, "previous.json");
    const output = join(directory, "policy.json");
    const artifact = join(directory, "release.json");
    const approval = join(directory, "approval.json");
    writeFileSync(previous, "");
    const release = (version: string) =>
      writeFileSync(
        artifact,
        JSON.stringify({
          version,
          url: `https://example.test/${version}.zip`,
          notes: "Fixture",
          sha256: "a".repeat(64),
          size: 42,
          architectures: ["arm64", "x86_64"],
          dataEpoch: 1,
          minimumMacOS: "12.0.0",
        }),
      );
    const execute = (operation: string, withdraw = "") =>
      spawnSync(
        process.execPath,
        [
          "scripts/desktop-update-policy.mjs",
          operation,
          previous,
          output,
          artifact,
          approval,
        ],
        { env: { ...env, ORKA_WITHDRAW_VERSION: withdraw }, encoding: "utf8" },
      );
    const publish = (operation: string, withdraw?: string) => {
      const result = execute(operation, withdraw);
      assert.equal(result.status, 0, result.stderr);
      const envelope = readFileSync(output, "utf8");
      const { payload, signature } = JSON.parse(envelope);
      const bytes = Buffer.from(payload, "base64");
      assert(verify(null, bytes, publicKey, Buffer.from(signature, "base64")));
      writeFileSync(previous, envelope);
      return JSON.parse(bytes.toString());
    };
    const approve = (audience: "early" | "public") => {
      const staged = execute("stage");
      assert.equal(staged.status, 0, staged.stderr);
      const manifest = JSON.parse(readFileSync(output, "utf8"));
      const payload = JSON.parse(
        Buffer.from(manifest.payload, "base64").toString(),
      );
      assert.equal(payload.purpose, "orka-desktop-rollout");
      writeFileSync(approval, JSON.stringify({ audience, manifest }));
    };
    release("0.4.0");
    assert.notEqual(
      execute("promote").status,
      0,
      "missing approval fails closed",
    );
    approve("early");
    assert.notEqual(
      execute("promote").status,
      0,
      "testers-only approval cannot reach the public feed",
    );
    approve("public");
    const published = publish("promote");
    assert.equal(published.release.version, "0.4.0");
    assert.equal(published.release.notes, "Fixture");
    const publishedEnvelope = readFileSync(previous, "utf8");
    assert.equal(publish("promote").sequence, 1);
    assert.equal(readFileSync(output, "utf8"), publishedEnvelope);
    assert.notEqual(execute("stage").status, 0);

    const publicApproval = readFileSync(approval, "utf8");
    const changedApproval = JSON.parse(publicApproval);
    const changedPayload = JSON.parse(
      Buffer.from(changedApproval.manifest.payload, "base64").toString(),
    );
    changedPayload.release.notes = "Changed after publication";
    const changedBytes = Buffer.from(JSON.stringify(changedPayload));
    changedApproval.manifest = {
      payload: changedBytes.toString("base64"),
      signature: sign(null, changedBytes, privateKey).toString("base64"),
    };
    writeFileSync(approval, JSON.stringify(changedApproval));
    assert.notEqual(execute("promote").status, 0);
    writeFileSync(approval, publicApproval);
    const freshEnvelope = readFileSync(previous, "utf8");
    const scheduled = spawnSync(
      process.execPath,
      ["scripts/desktop-update-policy.mjs", "renew", previous, output],
      { env: { ...env, ORKA_RENEW_WHEN_DUE: "true" }, encoding: "utf8" },
    );
    assert.equal(scheduled.status, 0, scheduled.stderr);
    assert.equal(
      readFileSync(output, "utf8"),
      freshEnvelope,
      "a scheduled renewal leaves a fresh policy alone",
    );
    const fresh = JSON.parse(
      Buffer.from(JSON.parse(freshEnvelope).payload, "base64").toString(),
    );
    const checkOutput = join(directory, "check-output");
    const checkFeed = (monitorKey = env.ORKA_UPDATE_PUBLIC_KEY) => {
      writeFileSync(checkOutput, "");
      return spawnSync(
        process.execPath,
        ["scripts/check-desktop-update-policy.mjs", previous],
        {
          env: {
            ...env,
            ORKA_UPDATE_MONITOR_PUBLIC_KEY: monitorKey,
            GITHUB_OUTPUT: checkOutput,
          },
          encoding: "utf8",
        },
      );
    };
    assert.equal(checkFeed().status, 0, "a fresh signed policy is healthy");
    assert.match(readFileSync(checkOutput, "utf8"), /^fresh=true\nchecked_at=/);
    for (const key of ["", "invalid"]) {
      assert.notEqual(checkFeed(key).status, 0);
      assert.match(
        readFileSync(checkOutput, "utf8"),
        /^key_error=Repository variable ORKA_UPDATE_MONITOR_PUBLIC_KEY is missing or invalid/,
      );
    }
    const staleKey = Buffer.from(
      generateKeyPairSync("ed25519").publicKey.export({ format: "jwk" }).x!,
      "base64url",
    ).toString("base64");
    assert.notEqual(
      checkFeed(staleKey).status,
      0,
      "a stale monitor key must alert",
    );
    assert.match(
      readFileSync(checkOutput, "utf8"),
      /^key_error=.*repository public key copy may be stale after a signing-key rotation/,
    );
    const dueBytes = Buffer.from(
      JSON.stringify({
        ...fresh,
        expires: Math.floor(Date.now() / 1000) + 41 * 3600,
      }),
    );
    writeFileSync(
      previous,
      JSON.stringify({
        payload: dueBytes.toString("base64"),
        signature: sign(null, dueBytes, privateKey).toString("base64"),
      }),
    );
    const due = spawnSync(
      process.execPath,
      ["scripts/desktop-update-policy.mjs", "renew", previous, output],
      { env: { ...env, ORKA_RENEW_WHEN_DUE: "true" }, encoding: "utf8" },
    );
    assert.equal(due.status, 0, due.stderr);
    const renewedDue = JSON.parse(
      Buffer.from(
        JSON.parse(readFileSync(output, "utf8")).payload,
        "base64",
      ).toString(),
    );
    assert.equal(renewedDue.sequence, 2, "a scheduled renewal signs when due");
    assert(renewedDue.expires > Math.floor(Date.now() / 1000) + 47 * 3600);
    assert.equal(
      checkFeed().status,
      0,
      "renewal begins before an alert is due",
    );
    assert.match(
      readFileSync(checkOutput, "utf8"),
      /^fresh=false\nchecked_at=/,
    );
    for (const hours of [29, -1, 49]) {
      const bytes = Buffer.from(
        JSON.stringify({
          ...fresh,
          expires: Math.floor(Date.now() / 1000) + hours * 3600,
        }),
      );
      writeFileSync(
        previous,
        JSON.stringify({
          payload: bytes.toString("base64"),
          signature: sign(null, bytes, privateKey).toString("base64"),
        }),
      );
      assert.notEqual(
        checkFeed().status,
        0,
        `policy with ${hours} hours left must alert`,
      );
      assert.equal(
        readFileSync(checkOutput, "utf8"),
        "",
        "expiry is not a key error",
      );
    }
    const altered = JSON.parse(freshEnvelope);
    altered.payload = dueBytes.toString("base64");
    writeFileSync(previous, JSON.stringify(altered));
    assert.notEqual(checkFeed().status, 0, "a modified policy must alert");
    writeFileSync(previous, "not a policy");
    assert.notEqual(checkFeed().status, 0, "an unreadable policy must alert");
    writeFileSync(previous, freshEnvelope);
    assert.equal(publish("renew").sequence, 2);
    const withdrawn = publish("withdraw", "0.4.0");
    assert.deepEqual(withdrawn.withdrawn, ["0.4.0"]);
    assert.equal(withdrawn.release, null);
    assert.notEqual(execute("promote").status, 0);
    release("0.4.1");
    assert.notEqual(
      execute("promote").status,
      0,
      "approval for another version fails",
    );
    approve("public");
    const archive = JSON.parse(readFileSync(artifact, "utf8"));
    writeFileSync(
      artifact,
      JSON.stringify({ ...archive, sha256: "b".repeat(64) }),
    );
    assert.notEqual(
      execute("promote").status,
      0,
      "changed archives require fresh review",
    );
    writeFileSync(artifact, JSON.stringify({ ...archive, notes: "Ignored" }));
    const fixed = publish("promote");
    assert.equal(fixed.release.notes, "Fixture");
    assert.equal(fixed.release.version, "0.4.1");
    assert.deepEqual(fixed.withdrawn, ["0.4.0"]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

void test("policy maintenance reads and updates the existing GitHub feed without an archive", () => {
  const directory = mkdtempSync(join(tmpdir(), "orka-policy-maintenance-"));
  try {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const previous = join(directory, "previous.json");
    const published = join(directory, "published.json");
    const policy = {
      schema: 1,
      sequence: 17,
      expires: Math.floor(Date.now() / 1000) - 1,
      release: { version: "0.4.1" },
      withdrawn: ["0.4.0"],
      minimumVersion: "0.3.0",
    };
    const bytes = Buffer.from(JSON.stringify(policy));
    writeFileSync(
      previous,
      JSON.stringify({
        payload: bytes.toString("base64"),
        signature: sign(null, bytes, privateKey).toString("base64"),
      }) + "\n",
    );
    // Model the Contents API, including wrapped base64 and the compare-and-swap SHA.
    writeFileSync(
      join(directory, "gh"),
      `#!/usr/bin/env node
const assert = require('node:assert/strict');
const fs = require('node:fs');
const args = process.argv.slice(2);
const endpoint = 'repos/fixture/desktop/contents/macos.json';
if (args[1] === 'repos/fixture/desktop/git/ref/heads/desktop-updates') {
  process.exit(process.env.FIXTURE_BRANCH_MISSING === 'true' ? 1 : 0);
} else if (args[1] === endpoint + '?ref=desktop-updates') {
  const content = fs.readFileSync(process.env.FIXTURE_PREVIOUS).toString('base64').match(/.{1,60}/g).join('\\n');
  console.log(JSON.stringify({ content, sha: 'fixture-sha' }));
} else {
  assert.deepEqual(args.slice(0, 4), ['api', '--method', 'PUT', endpoint]);
  assert(args.includes('branch=desktop-updates'));
  assert(args.includes('sha=fixture-sha'));
  const content = args.find(arg => arg.startsWith('content=')).slice(8);
  fs.writeFileSync(process.env.FIXTURE_PUBLISHED, Buffer.from(content, 'base64'));
}
`,
      { mode: 0o755 },
    );
    const env = {
      ...process.env,
      PATH: `${directory}:${process.env.PATH}`,
      GITHUB_REPOSITORY: "fixture/desktop",
      RUNNER_TEMP: directory,
      ORKA_UPDATE_SIGNING_KEY: privateKey
        .export({ type: "pkcs8", format: "pem" })
        .toString(),
      ORKA_UPDATE_PUBLIC_KEY: Buffer.from(
        publicKey.export({ format: "jwk" }).x!,
        "base64url",
      ).toString("base64"),
      ORKA_RENEW_WHEN_DUE: "true",
      ORKA_MINIMUM_VERSION: "",
      FIXTURE_PREVIOUS: previous,
      FIXTURE_PUBLISHED: published,
    };
    const run = (operation: string, extra = {}) =>
      spawnSync("bash", ["scripts/publish-desktop-update-policy.sh"], {
        env: { ...env, ORKA_OPERATION: operation, ...extra },
        encoding: "utf8",
      });
    const readPublished = () => {
      const envelope = JSON.parse(readFileSync(published, "utf8"));
      const payload = Buffer.from(envelope.payload, "base64");
      assert(
        verify(
          null,
          payload,
          publicKey,
          Buffer.from(envelope.signature, "base64"),
        ),
      );
      writeFileSync(previous, readFileSync(published));
      rmSync(published);
      return JSON.parse(payload.toString());
    };
    const renewed = run("renew");
    assert.equal(renewed.status, 0, renewed.stderr);
    const next = readPublished();
    assert.deepEqual(next, { ...policy, sequence: 18, expires: next.expires });
    assert(next.expires > Math.floor(Date.now() / 1000) + 47 * 3600);
    assert.equal(run("renew").status, 0);
    assert(!existsSync(published), "a fresh policy is not rewritten");
    const withdrawn = run("withdraw", { ORKA_WITHDRAW_VERSION: "0.4.1" });
    assert.equal(withdrawn.status, 0, withdrawn.stderr);
    const blocked = readPublished();
    assert.equal(blocked.sequence, 19);
    assert.equal(blocked.release, null);
    assert.deepEqual(blocked.withdrawn, ["0.4.0", "0.4.1"]);
    assert.equal(blocked.minimumVersion, "0.3.0");
    assert.notEqual(run("renew", { FIXTURE_BRANCH_MISSING: "true" }).status, 0);
    rmSync(previous);
    assert.notEqual(run("renew").status, 0, "a missing feed fails closed");
    assert(!existsSync(published));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
