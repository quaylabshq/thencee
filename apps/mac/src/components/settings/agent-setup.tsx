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
      : data.connections.filter((c) => c.agentEligible && c.agentPrepared)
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
            connector. Select Inbox and Inbox management only. Use the approved
            repository access and enable the two assigned work tools after
            connecting.
          </p>
          <Instructions
            value={data.routineConnectorUrl}
            label="Copy connector URL"
          />
          <Instructions
            value="Use get_assigned_work to read the task or follow-up in the same session. Stay within your approved access. Use report_assigned_work for updates, questions, blockers and your final reply. For Inbox threads, reply naturally in text or Markdown. Follow the returned requirements for private assignments."
            label="Copy routine instructions"
          />
        </>
      ) : (
        <>
          <p>
            Use the setup prompt once in Grokbot. Approve a dedicated connection
            for Inbox and Inbox management. Only the coordinator can use it.
            Existing agents keep their access.
          </p>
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
