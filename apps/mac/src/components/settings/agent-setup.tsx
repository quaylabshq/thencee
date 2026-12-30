import { CopyIcon } from "lucide-react";
import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { CopyLinkButton } from "../ui/copy-link-button.js";
import { Field } from "../ui/field.js";
import { Button } from "../ui/button.js";
import { Modal } from "../ui/modal.js";
import { Disclosure } from "./agent-setup-parts.js";
import type { Directory, Registry } from "./agent-registry.js";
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
        className="th-field__input inbox-destination"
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
  label = "Copy prompt",
  iconOnly = false,
}: {
  value?: string;
  label?: string;
  iconOnly?: boolean;
}) {
  const [error, setError] = useState("");
  return value ? (
    <>
      <CopyLinkButton
        value={value}
        icon={CopyIcon}
        iconOnly={iconOnly}
        label={label}
        copiedMessage="Instructions copied"
        errorTitle="Couldn’t copy instructions"
        onError={setError}
      />
      {error && <p role="alert">{error}</p>}
    </>
  ) : null;
}

export function SetupPrompt({
  value,
  label,
}: {
  value?: string;
  label?: string;
}) {
  return value ? (
    <Disclosure
      title="Setup prompt"
      action={<Instructions value={value} label={label} />}
    >
      <pre className="agent-prompt">{value}</pre>
    </Disclosure>
  ) : (
    <p role="alert">Setup instructions unavailable. Refresh to try again.</p>
  );
}

export function McpSetup({
  data,
  directory,
  close,
  returnFocus,
}: {
  data: Registry;
  directory: Directory;
  close: (agentId?: string) => void;
  returnFocus: (event: Event) => void;
}) {
  const [role, choose] = useState("worker");
  const [initialIds] = useState(
    () => new Set(data.agents.map((item) => item.id)),
  );
  const [message, setMessage] = useState("");
  const request = useRef({ version: 0 });
  useLayoutEffect(() => {
    const current = request.current;
    return () => {
      current.version++;
    };
  }, [role]);
  const endpoint = data.routineConnectorUrl;
  async function refresh() {
    setMessage("");
    const attempt = ++request.current.version;
    const latest = await directory.refresh();
    if (attempt !== request.current.version) return;
    const expected = role === "worker" ? "executor" : "coordinator";
    const added = latest?.agents.find(
      (a) =>
        a.provider === "mcp" &&
        !initialIds.has(a.id) &&
        a.environments.some((env) => env.role === expected),
    );
    if (added) close(added.id);
    else if (latest)
      setMessage(
        "No new connections for this role yet. Finish setup in your agent and refresh.",
      );
  }
  return (
    <Modal
      title="Connect an MCP agent"
      className="agent-dialog"
      onClose={() => close()}
      onCloseAutoFocus={returnFocus}
      footer={
        <Button
          variant="primary"
          disabled={directory.loading}
          onClick={() => void refresh()}
        >
          {directory.loading ? "Refreshing…" : "Refresh connections"}
        </Button>
      }
    >
      <div className="agent-form">
        {endpoint && (
          <div className="agent-row">
            <span>New connection</span>
            <span className="agent-address" title={endpoint}>
              {endpoint}
            </span>
            <Instructions
              value={endpoint}
              label="Copy connector URL"
              iconOnly
            />
          </div>
        )}
        <Disclosure title="Advanced permissions">
          <p>
            Use a new connection. Turn on “Inbox only” and select your projects.
            Otherwise turn off “Only me items” and keep only “Inbox messages”
            and “Send messages and manage handoffs”.
          </p>
        </Disclosure>
        <Choice
          label="Role"
          value={role}
          onChange={(value) => {
            choose(value);
            setMessage("");
          }}
        >
          <option value="worker">Worker</option>
          <option value="orchestrator">Orchestrator</option>
        </Choice>
        <div className="agent-fields">
          <SetupPrompt
            value={
              role === "worker"
                ? data.mcpWorkerSetupPrompt
                : data.mcpOrchestratorSetupPrompt
            }
          />
          <p>
            Paste it into your agent. Refresh to grant access and test pickup.
          </p>
        </div>
        {message && <p role="status">{message}</p>}
      </div>
    </Modal>
  );
}

export function Connector({
  data,
  id,
  choose,
  current,
}: {
  data: Registry;
  id: string;
  choose: (id: string) => void;
  current?: string;
}) {
  const options = data.connections
    .filter((c) => c.agentEligible && c.agentPrepared)
    .filter(
      (c) =>
        c.id === current ||
        !data.agents.some((agent) =>
          agent.environments.some((env) => env.connectionId === c.id),
        ),
    );
  return (
    <>
      <p>
        Approve Inbox and Inbox management on a dedicated connection for
        Grokbot.
      </p>
      <Choice label="Dedicated connection" value={id} onChange={choose}>
        <option value="">
          {current ? "Keep current connection" : "Choose a connection"}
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
