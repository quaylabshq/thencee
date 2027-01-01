import assert from "node:assert/strict";
import { createPublicKey, verify } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";

function keyError(message) {
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `key_error=${message}\n`);
  }
  throw new Error(message);
}

const encodedKey = process.env.ORKA_UPDATE_MONITOR_PUBLIC_KEY ?? "";
const rawKey = Buffer.from(encodedKey, "base64");
if (rawKey.length !== 32 || rawKey.toString("base64") !== encodedKey) {
  keyError(
    "Repository variable ORKA_UPDATE_MONITOR_PUBLIC_KEY is missing or invalid. Copy the base64 public key from ORKA_UPDATE_PUBLIC_KEY in macos-update-publishing.",
  );
}
const publicKey = createPublicKey({
  key: { kty: "OKP", crv: "Ed25519", x: rawKey.toString("base64url") },
  format: "jwk",
});
const envelope = JSON.parse(readFileSync(process.argv[2], "utf8"));
const payload = Buffer.from(envelope.payload, "base64");
if (
  !verify(null, payload, publicKey, Buffer.from(envelope.signature, "base64"))
) {
  keyError(
    "The published update policy signature does not match ORKA_UPDATE_MONITOR_PUBLIC_KEY. The repository public key copy may be stale after a signing-key rotation. Compare it with ORKA_UPDATE_PUBLIC_KEY in macos-update-publishing and update the copy if different. If the keys match, investigate the feed signature. Policy expiry could not be verified.",
  );
}
const policy = JSON.parse(payload);
const now = Math.floor(Date.now() / 1000);
const version = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;
assert(
  policy.schema === 1 &&
    Number.isSafeInteger(policy.sequence) &&
    policy.sequence > 0 &&
    Number.isSafeInteger(policy.expires) &&
    policy.expires <= now + 48 * 3600 + 300 &&
    typeof policy.minimumVersion === "string" &&
    version.test(policy.minimumVersion) &&
    Array.isArray(policy.withdrawn) &&
    policy.withdrawn.every(
      (item) => typeof item === "string" && version.test(item),
    ),
  "The published update policy has an invalid schema, sequence, expiry or version list",
);
const remaining = (policy.expires - now) / 3600;
console.log(
  `Published policy ${policy.sequence} expires at ${new Date(policy.expires * 1000).toISOString()} (${remaining.toFixed(1)} hours left).`,
);
assert(remaining > 30, "Renew the desktop update policy immediately");
if (process.env.GITHUB_OUTPUT) {
  const checkedAt = new Date(now * 1000).toISOString().replace(".000Z", "Z");
  appendFileSync(
    process.env.GITHUB_OUTPUT,
    `fresh=${remaining > 42}\nchecked_at=${checkedAt}\n`,
  );
}
