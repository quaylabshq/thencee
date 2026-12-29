import { CopyIcon } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { createRequestId } from "../../lib/request-id.js";
import { inboxRequest } from "../platform/inbox-command.js";
import { Button } from "../ui/button.js";
import { CopyLinkButton } from "../ui/copy-link-button.js";
import { Field } from "../ui/field.js";
import { Modal } from "../ui/modal.js";
import { TextField } from "../ui/text-field.js";
import {
  agentProviders,
  useAgentChange,
  type Agent,
  type Directory,
  type Probe,
  type Provider,
  type Registry,
} from "./agent-registry.js";

export function Choice({
  label,
  value,
  children,
  onChange,
  disabled,
}: {
  label: string;
  value: string;
  children: ReactNode;
  onChange: (v: string) => void;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <Field label={label} id={id} disabled={disabled}>
      <select
        id={id}
        className="ui-field__input inbox-destination"
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      >
        {children}
      </select>
    </Field>
  );
}

export function Instructions({
  value,
  label = "Copy setup prompt",
}: {
  value?: string;
  label?: string;
}) {
  const [error, setError] = useState("");
  return value ? (
    <>
      <CopyLinkButton
        value={value}
        icon={CopyIcon}
        label={label}
        copiedMessage="Instructions copied"
        errorTitle="Couldn’t copy instructions"
        onError={setError}
      />
      {error && <p role="alert">{error}</p>}
    </>
  ) : null;
}

export function Connector({
  routine,
  data,
  id,
  choose,
  current,
}: {
  routine: boolean;
  data: Registry;
  id: string;
  choose: (id: string) => void;
  current?: string;
}) {
  const options = (
    routine
      ? data.routineConnections
      : data.connections.filter((c) => c.agentEligible)
  ).filter(
    (c) =>
      c.id === current ||
      !data.agents.some((agent) =>
        agent.environments.some((env) => env.connectionId === c.id),
      ),
  );
  return (
    <>
      {routine ? (
        <>
          <p>
            Create an API-triggered cloud routine with a dedicated Thencee MCP
            connector. Select Inbox and Inbox management only. Grant read access
            to the repository and enable the two assigned work tools after
            connecting.
          </p>
          <Instructions
            value={data.routineConnectorUrl}
            label="Copy connector URL"
          />
          <Instructions
            value="Follow the trigger message. Read the assigned attempt with get_assigned_work and report progress, questions and evidence with report_assigned_work. Verify the full Git revision before reading. Never write to the repository. Stop when you ask for a decision or lose access."
            label="Copy routine instructions"
          />
        </>
      ) : (
        <>
          <p>
            Paste the setup prompt into Grokbot. Approve a dedicated connection
            for Inbox and Inbox management. Only the coordinator can use it.
            Existing agents keep their access.
          </p>
          <Instructions value={data.agentSetupPrompt} />
        </>
      )}
      <Choice label="Dedicated connection" value={id} onChange={choose}>
        <option value="">
          {current && !routine
            ? "Keep current connection"
            : "Choose a connection"}
        </option>
        {options.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </Choice>
      {!options.length && (
        <p>After you authorize a new connector, refresh this list.</p>
      )}
    </>
  );
}

export function TriggerSecret({
  value,
  change,
}: {
  value: string;
  change: (s: string) => void;
}) {
  return (
    <TextField
      type="password"
      autoComplete="off"
      label="Routine trigger token"
      hint="Saved in Keychain on this Mac. Use only the token for this routine."
      value={value}
      onChange={(e) => change(e.target.value)}
    />
  );
}

export function AgentSetup({
  directory,
  data,
  existing,
  close,
  connected,
}: {
  directory: Directory;
  data: Registry;
  existing?: Agent;
  close: () => void;
  connected: (agentId: string, envId: string) => void;
}) {
  const [provider, setProvider] = useState<Provider>(
    existing?.provider ?? "codex",
  );
  const [agentId] = useState(() => existing?.id ?? createRequestId()),
    [environmentId] = useState(createRequestId);
  const [kind, setKind] = useState("local"),
    [mode, setMode] = useState("scheduled");
  const [name, setName] = useState(existing?.name ?? agentProviders[provider]),
    [label, setLabel] = useState("");
  const [connection, setConnection] = useState(""),
    [target, setTarget] = useState(""),
    [secret, setSecret] = useState("");
  const [probe, setProbe] = useState<Probe>(),
    [checking, check] = useState(false),
    [error, report] = useState("");
  const { submit, busy, error: failure, clear } = useAgentChange(directory);
  const coordinator = provider === "grok",
    cloud = coordinator || kind === "cloud",
    routine = provider === "claude" && cloud;
  const connector = coordinator || routine;
  const title = existing ? "Add environment" : "Connect agent";
  const valid =
    name.trim() &&
    label.trim() &&
    name.trim().length + label.trim().length <= 77 &&
    (!connector || connection) &&
    (coordinator ||
      (probe?.operations.length &&
        (!cloud ||
          (routine
            ? target.trim() && secret.trim()
            : /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(target.trim())))));
  const reset = () => {
    setProbe(undefined);
    report("");
    setConnection("");
    setTarget("");
    setSecret("");
    clear();
  };
  async function detect() {
    check(true);
    report("");
    try {
      const result = await inboxRequest<Probe>(
        directory.account,
        "probeAgent",
        { provider, kind },
      );
      setProbe(result);
      if (!result.installed)
        report(
          "Install " + agentProviders[provider] + " on this Mac, then retry.",
        );
      else if (!result.signedIn)
        report(
          "Sign in to " +
            agentProviders[provider] +
            " on this Mac, then retry.",
        );
      else if (!result.supported)
        report(
          "Update the installed command line tool to use this environment.",
        );
    } catch {
      setProbe(undefined);
      report("Couldn’t check this Mac. Try again.");
    } finally {
      check(false);
    }
  }
  async function connect() {
    if (!valid) return;
    const ok = await submit({
      action: "connectAgent",
      environmentId,
      agentId,
      provider,
      kind: cloud ? "cloud" : "local",
      mode: coordinator ? mode : "runner",
      confirmed: true,
      name: name.trim(),
      environmentName: label.trim(),
      ...(connector && { connectionId: connection }),
      ...(cloud && !coordinator && { cloudEnvironment: target.trim() }),
      ...(routine && { routineKey: secret.trim() }),
    });
    if (!ok) return;
    if (!coordinator) await submit({ action: "verifyAgent", environmentId });
    connected(agentId, environmentId);
  }
  return (
    <Modal
      title={title}
      heading={title}
      closeDisabled={checking || busy}
      onClose={close}
      error={failure || error}
      footer={
        <Button
          variant="primary"
          disabled={!valid || busy || checking}
          onClick={() => void connect()}
        >
          Connect environment
        </Button>
      }
    >
      <fieldset
        className="agent-form"
        disabled={checking || busy}
        onChange={() => clear()}
      >
        {!existing && (
          <Choice
            label="Provider"
            value={provider}
            onChange={(v) => {
              const next = v as Provider;
              setProvider(next);
              setName(agentProviders[next]);
              reset();
            }}
          >
            {Object.entries(agentProviders).map(([id, text]) => (
              <option key={id} value={id}>
                {text}
              </option>
            ))}
            <option disabled>Dot · Event delivery unavailable</option>
          </Choice>
        )}
        <TextField
          label="Agent name"
          disabled={!!existing}
          value={name}
          maxLength={60}
          onChange={(e) => setName(e.target.value)}
        />
        {coordinator ? (
          <Choice label="Cloud pickup" value={mode} onChange={setMode}>
            <option value="scheduled">Check every 5 minutes</option>
            <option value="webhook">Wake by webhook</option>
          </Choice>
        ) : (
          <Choice
            label="Environment"
            value={kind}
            onChange={(v) => {
              setKind(v);
              reset();
            }}
          >
            <option value="local">Local</option>
            <option value="cloud">Cloud</option>
          </Choice>
        )}
        <TextField
          label="Environment name"
          placeholder={coordinator ? "Inbox coordinator" : "Studio Mac"}
          maxLength={77 - name.trim().length}
          value={label}
          onChange={(e) => setLabel(e.target.value)}
        />
        {!coordinator && (
          <>
            <p>
              {cloud
                ? "Requires this Mac online to start and resume work. Configure read-only repository access with the provider. Cloud work is limited to investigation and review at an exact Git revision. Provider usage limits apply."
                : "Work runs in folders you approve. Leave Thencee running on this Mac to pick up assignments."}
            </p>
            <div className="agent-row">
              <Button onClick={() => void detect()}>
                {checking
                  ? "Checking…"
                  : probe?.operations.length
                    ? "Check again"
                    : "Check sign-in"}
              </Button>
              {!!probe?.operations.length && (
                <p role="status">Signed in on this Mac</p>
              )}
            </div>
            {cloud && (
              <TextField
                label={
                  routine ? "Routine trigger ID or URL" : "Cloud environment ID"
                }
                value={target}
                onChange={(e) => setTarget(e.target.value)}
              />
            )}
          </>
        )}
        {connector && (
          <>
            <Connector
              routine={routine}
              data={data}
              id={connection}
              choose={setConnection}
            />
            <Button
              variant="tertiary"
              disabled={directory.loading}
              onClick={() => void directory.refresh()}
            >
              Refresh connections
            </Button>
            {routine && <TriggerSecret value={secret} change={setSecret} />}
          </>
        )}
      </fieldset>
    </Modal>
  );
}
