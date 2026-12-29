import { useState } from "react";
import { inboxRequest } from "../platform/inbox-command.js";
import { Button } from "../ui/button.js";
import { TextField } from "../ui/text-field.js";
import {
  agentProviders,
  type Directory,
  type Kind,
  type Probe,
  type Provider,
  type Registry,
} from "./agent-registry.js";
import { Choice, Connector, TriggerSecret } from "./agent-setup.js";
import {
  CheckRow,
  Foot,
  Notice,
  environmentTitle,
} from "./agent-setup-parts.js";
import type { Plan } from "./agent-setup-access.js";

export function AgentLink({
  directory,
  data,
  provider,
  kind,
  plan,
  back,
  save,
}: {
  directory: Directory;
  data: Registry;
  provider: Provider;
  kind: Kind;
  plan: Plan;
  back: () => void;
  save: (plan: Plan) => void;
}) {
  const [draft, update] = useState(plan);
  const [checking, check] = useState(false),
    [error, report] = useState("");
  const local = kind === "local",
    routine = !local && provider === "claude";
  const { probe } = draft;
  const name = agentProviders[provider];
  const targetValid =
    local ||
    (routine
      ? draft.target.trim() &&
        draft.key.trim() &&
        data.routineConnections.some((c) => c.id === draft.connectionId)
      : draft.target.length <= 256 &&
        /^[a-zA-Z0-9][a-zA-Z0-9_-]*(?:~[a-zA-Z0-9_-]+)?$/.test(draft.target));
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
        { provider, kind },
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
        <h4>
          {local
            ? "Allow local work on this Mac?"
            : routine
              ? "Connect a cloud routine"
              : "Choose a signed-in computer"}
        </h4>
        <p>
          {local
            ? "Thencee can start " +
              name +
              " in the folders you approve. Your login stays on this Mac."
            : routine
              ? "Create a read-only routine on the web. This Mac sends the initial trigger and follows up in the same session."
              : "The computer sends requests and replies to Codex Cloud. Keep it online to receive results."}
        </p>
      </div>
      {!local && !routine && (
        <Choice label="Send through" value="this" onChange={() => {}} disabled>
          <option value="this">This Mac</option>
        </Choice>
      )}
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
      {!local && (
        <TextField
          label={routine ? "Routine trigger ID or URL" : "Cloud environment ID"}
          value={draft.target}
          onChange={(e) => update({ ...draft, target: e.target.value })}
        />
      )}
      {routine && (
        <>
          <Connector
            data={data}
            routine
            id={draft.connectionId}
            choose={(connectionId) =>
              update({ ...draft, connectionId, scopes: [] })
            }
          />
          <Button
            disabled={directory.loading}
            onClick={() => void directory.refresh()}
          >
            Refresh connections
          </Button>
          <TriggerSecret
            value={draft.key}
            change={(key) => update({ ...draft, key })}
          />
        </>
      )}
      <Notice>
        {local
          ? "Thencee listens while running. Pause pickup at any time."
          : "Cloud permission is limited to investigation and review at a clean, exact revision. Choose another runner on that Mac. Provider usage limits apply."}
      </Notice>
      <Foot
        back={back}
        label={
          local
            ? "Allow local runs"
            : "Link " + environmentTitle(provider, kind)
        }
        disabled={checking || !ready || !targetValid || !draft.label.trim()}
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
