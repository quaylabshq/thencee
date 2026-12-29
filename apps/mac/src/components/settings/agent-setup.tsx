import { CopyIcon } from "lucide-react";
import { useId, useState, type ReactNode } from "react";

import { CopyLinkButton } from "../ui/copy-link-button.js";
import { Field } from "../ui/field.js";
import { TextField } from "../ui/text-field.js";
import type { Registry } from "./agent-registry.js";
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

export function coordinatorConnections(data: Registry, current?: string) {
  return data.connections.filter(
    (c) =>
      c.agentPrepared &&
      c.agentEligible &&
      (c.id === current || !inUse(data, c.id)),
  );
}

function inUse(data: Registry, id: string) {
  return data.agents.some((agent) =>
    agent.environments.some((env) => env.connectionId === id),
  );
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
  const options = routine
    ? data.routineConnections.filter(
        (c) => c.id === current || !inUse(data, c.id),
      )
    : coordinatorConnections(data, current);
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
        <p>Reuse this bot’s Thencee connection. It may be listed as Cursor.</p>
      )}
      <Choice
        label={routine ? "Dedicated connection" : "Bot connection"}
        value={id}
        onChange={choose}
      >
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
      {!options.length && (routine || !current) && (
        <p>
          {routine
            ? "After you authorize a new connector, refresh this list."
            : "Use the setup prompt in Grokbot, approve the coordinator role, then refresh connections."}
        </p>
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
