import { useState } from "react";
import { inboxRequest } from "../platform/inbox-command.js";
import { Button } from "../ui/button.js";
import { TextField } from "../ui/text-field.js";
import {
  agentProviders,
  type Directory,
  type Probe,
  type Provider,
} from "./agent-registry.js";
import { CheckRow, Foot, Notice } from "./agent-setup-parts.js";
import type { Plan } from "./agent-setup-access.js";

export function AgentLink({
  directory,
  provider,
  plan,
  back,
  save,
}: {
  directory: Directory;
  provider: Provider;
  plan: Plan;
  back: () => void;
  save: (plan: Plan) => void;
}) {
  const [draft, update] = useState(plan);
  const [checking, check] = useState(false),
    [error, report] = useState("");
  const { probe } = draft;
  const name = agentProviders[provider];
  const ready =
    probe?.installed &&
    probe.signedIn &&
    probe.supported &&
    probe.operations.length &&
    probe.resumeSupported !== false;
  async function detect() {
    check(true);
    report("");
    try {
      const result = await inboxRequest<Probe>(
        directory.account,
        "probeAgent",
        { provider, kind: "local" },
      );
      update((current) => ({ ...current, probe: result }));
      if (!result.installed)
        report("Install " + name + " on this Mac and retry.");
      else if (!result.signedIn)
        report("Sign in to " + name + " on this Mac and retry.");
      else if (
        !result.supported ||
        result.resumeSupported === false ||
        !result.operations.length
      )
        report(
          "This version cannot start and resume this work. Update the command line tool and retry.",
        );
    } catch {
      update((current) => ({ ...current, probe: undefined }));
      report("Couldn’t check this Mac. Retry the sign-in check.");
    } finally {
      check(false);
    }
  }
  return (
    <>
      <div>
        <h4>Allow local work on this Mac?</h4>
        <p>
          Thencee can start {name} in the folders you approve. Your login stays
          on this Mac.
        </p>
      </div>
      <div className="agent-inset">
        <CheckRow ok={!!probe?.installed}>
          {name} CLI {probe?.cliVersion}
          <span>
            {probe?.installed
              ? "Installed on this Mac"
              : "Check your installation and provider account."}
          </span>
        </CheckRow>
        {probe && (
          <CheckRow ok={!!ready}>
            {probe.signedIn ? "Signed in" : "Sign-in needed"}
            <span>
              {ready
                ? "Start and resume commands available."
                : "Verify access before continuing."}
            </span>
          </CheckRow>
        )}
        {error && <p role="alert">{error}</p>}
        <Button disabled={checking} onClick={() => void detect()}>
          {checking
            ? "Checking…"
            : error
              ? "Retry"
              : probe
                ? "Check again"
                : "Check sign-in"}
        </Button>
      </div>
      <TextField
        label="Environment name"
        value={draft.label}
        maxLength={55}
        onChange={(e) => update({ ...draft, label: e.target.value })}
      />
      <Notice>Thencee listens while running. Pause pickup at any time.</Notice>
      <Foot
        back={back}
        label="Allow local runs"
        disabled={checking || !ready || !draft.label.trim()}
        next={() =>
          save({
            ...draft,
            operations: draft.operations.filter((op) =>
              probe?.operations.includes(op),
            ),
          })
        }
      />
    </>
  );
}
