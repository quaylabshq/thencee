import {
  WorkerApproval,
  WorkerModel,
  useWorkerEdit,
} from "./worker-settings.js";
import { useRef, useState } from "react";
import {
  InfoIcon,
  PauseIcon,
  PlayIcon,
  RefreshCwIcon,
  UnplugIcon,
} from "lucide-react";
import type { Project } from "../../types.js";
import { Button } from "../ui/button.js";
import { ItemMenuButton, type ItemMenuAction } from "../ui/item-menu.js";
import { EnvironmentIcon } from "./agent-setup-parts.js";
import {
  grantAvailability,
  type Agent,
  type Directory,
  type Environment,
  type Registry,
} from "./agent-registry.js";
import { AgentAccess, type Panel } from "./agent-access.js";

function available(env: Environment, mcp: boolean, registration: boolean) {
  if (env.status === "paused") return "Paused";
  if (env.testPending)
    return env.role === "executor" ? "Check requested" : "Testing…";
  if (mcp && (env.status !== "verified" || !env.grants.length))
    return "Messaging only";
  if (env.status !== "verified")
    return env.status === "pending" ? "Needs test" : "Needs attention";
  if (!env.grants.length) return "Add project";
  const states = new Set(
    env.grants.map((grant) => grantAvailability(env, grant, mcp, registration)),
  );
  if (states.has("Available")) return "Available";
  if (states.has("Offline")) return "Offline";
  if (mcp) return "Messaging only";
  if (states.has("Needs Inbox access")) return "Needs Inbox access";
  if (states.has("Private requests only")) return "Private requests only";
  if (states.has("Needs test")) return "Needs test";
  if (states.has("Needs approval")) return "Needs approval";
  return "Check access";
}
export function AgentStatus({ label }: { label: string }) {
  return (
    <span className="agent-state" data-ready={label === "Available"}>
      {label}
    </span>
  );
}
export function agentSummary(
  agent: Agent,
  expanded: boolean,
  registration: boolean,
) {
  const environments = agent.environments;
  if (!environments.length) return "Not connected";
  const states = environments.map((env) =>
    available(env, agent.provider === "mcp", registration),
  );
  if (environments.length === 1) {
    const env = environments[0];
    return agent.provider !== "mcp" &&
      !env.lastVerifiedAt &&
      !env.testPending &&
      env.status === "pending"
      ? "Setup in progress"
      : states[0];
  }
  const count = environments.length + " environments";
  const attention = states.find((status) => status !== "Available");
  return !expanded && attention ? count + " · " + attention : count;
}
export function AgentEnvironment({
  agent,
  env,
  inbox,
  data,
  directory,
  projects,
}: {
  agent: Agent;
  env: Environment;
  inbox?: () => void;
  data: Registry;
  directory: Directory;
  projects: Project[];
}) {
  const [panel, show] = useState<Panel>();
  const more = useRef<HTMLButtonElement>(null);
  const mcp = agent.provider === "mcp";
  const paired = data.localEnvironments.find((item) => item.id === env.id);
  const edit = useWorkerEdit(directory, { environmentId: env.id });
  const settings =
    !mcp &&
    env.mode === "runner" &&
    env.role === "executor" &&
    env.kind === "local" &&
    paired?.localSettings;
  const coordinator = env.role === "coordinator",
    paused = env.status === "paused";
  const local =
    env.hosted || mcp || !!paired || (coordinator && env.mode !== "bridge");
  const status = available(env, mcp, data.inboxRegistrationVersion === 1);
  const approved = env.grants.filter((g) => g.status === "verified");
  const names = approved
    .map((g) => data.projects.find((p) => p.id === g.projectId)?.name)
    .filter(Boolean);
  const varied =
    !mcp &&
    new Set(approved.map((g) => [...g.operations].sort().join(","))).size > 1;
  const caption = [
    env.kind === "local" ? "Local" : "Cloud",
    names.join(", "),
    varied && "Access varies by project",
  ]
    .filter(Boolean)
    .join(" · ");
  const testReason = paused
    ? "Resume this connection first."
    : env.testPending && (coordinator || mcp || !local)
      ? "A check is already in progress."
      : coordinator && !local
        ? "Run the check on the paired Mac."
        : undefined;
  function fromMenu(next: Panel) {
    more.current?.focus({ preventScroll: true });
    show(next);
  }
  const actions: ItemMenuAction[] = [
    {
      id: "details",
      label: "Connection details",
      icon: InfoIcon,
      onSelect: () => fromMenu("details"),
    },
    {
      id: "test",
      label: "Test",
      icon: PlayIcon,
      disabled: !!testReason,
      reason: testReason,
      onSelect: () =>
        fromMenu(
          (coordinator || mcp) && !env.grants.length ? "access" : "test",
        ),
    },
    {
      id: "pause",
      label: paused ? "Resume" : "Pause",
      icon: paused ? PlayIcon : PauseIcon,
      disabled: paused && !local,
      reason: paused && !local ? "Resume on the paired Mac." : undefined,
      onSelect: () => fromMenu(paused ? "reconnect" : "pause"),
    },
  ];
  if (local && !env.hosted && !mcp && (!paused || coordinator))
    actions.push({
      id: "reconnect",
      label: coordinator ? "Change trigger" : "Reconnect",
      icon: RefreshCwIcon,
      onSelect: () => fromMenu(paused ? "reconnect" : "pause"),
    });
  actions.push({
    id: "disconnect",
    label: "Disconnect",
    icon: UnplugIcon,
    danger: true,
    separator: true,
    onSelect: () => fromMenu("revoke"),
  });
  return (
    <section className="agent-environment" aria-label={env.name}>
      <div className="agent-row">
        <EnvironmentIcon kind={env.kind} />
        <div className="agent-label">
          <strong>{env.name}</strong>
          <span>{caption}</span>
          {settings && (
            <WorkerModel
              account={directory.account}
              provider={agent.provider}
              value={settings}
              {...edit}
            />
          )}
        </div>
        <div className="agent-row agent-actions">
          <AgentStatus label={status} />
          <Button
            size="sm"
            onClick={(event) => {
              event.currentTarget.focus({ preventScroll: true });
              show("access");
            }}
          >
            Access
          </Button>
          <span className="agent-more" title={"More actions for " + env.name}>
            <ItemMenuButton
              triggerRef={more}
              label={"More actions for " + env.name}
              actions={actions}
            />
          </span>
        </div>
      </div>
      {settings && <WorkerApproval value={settings} {...edit} />}
      {edit.error && <p role="alert">{edit.error}</p>}
      {env.testPending && !env.hosted && !coordinator && (
        <p>
          {mcp
            ? "Refresh after your worker replies to the test task."
            : local
              ? "Choose Test, then Check runner to finish the sign-in check."
              : "Open My Agents on the paired Mac and choose Test, then Check runner."}
        </p>
      )}
      {panel && (
        <AgentAccess
          directory={directory}
          data={data}
          projects={projects}
          agent={agent}
          env={env}
          initial={panel}
          inbox={inbox}
          close={() => show(undefined)}
        />
      )}
    </section>
  );
}
