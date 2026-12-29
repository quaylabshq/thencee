import { useState } from "react";
import {
  CloudIcon,
  LaptopIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  SparklesIcon,
  SquareTerminalIcon,
  WorkflowIcon,
} from "lucide-react";
import type { Project } from "../../types.js";
import { Button } from "../ui/button.js";
import { Icon } from "../ui/icon.js";
import { operations } from "../platform/agent-operations.js";
import { SettingsHeading } from "./settings-shared.js";
import {
  type Agent,
  type Environment,
  type Registry,
  type Directory,
} from "./agent-registry.js";
import { AgentSetup } from "./agent-setup.js";
import { AgentAccess, type Panel } from "./agent-access.js";

const glyphs = {
  codex: SquareTerminalIcon,
  claude: SparklesIcon,
  grok: WorkflowIcon,
};
const labels = {
  pending: "Needs test",
  verified: "Verified",
  paused: "Paused",
  attention: "Needs attention",
};

function availability(env: Environment) {
  if (env.status === "paused") return labels.paused;
  if (env.testPending)
    return env.role === "executor" ? "Check requested" : "Testing…";
  if (env.status !== "verified") return labels[env.status];
  if (!env.grants.length) return "Add project";
  if (
    env.grants.some(
      (g) =>
        g.status === "verified" && (env.role === "coordinator" || g.online),
    )
  )
    return "Available";
  if (env.grants.some((g) => g.status === "pending")) return "Needs approval";
  return env.grants.some((g) => g.status === "verified")
    ? "Offline"
    : "Check access";
}

function EnvironmentCard({
  env,
  data,
  open,
}: {
  env: Environment;
  data: Registry;
  open: (panel: Panel) => void;
}) {
  const local = data.localEnvironments.some((row) => row.id === env.id);
  const coordinator = env.role === "coordinator";
  const paused = env.status === "paused";
  const label = availability(env);
  const compact =
    !coordinator && env.status === "pending" && !env.grants.length;
  const approved = env.grants.filter((item) => item.status === "verified");
  const names = approved
    .map((item) => data.projects.find((p) => p.id === item.projectId)?.name)
    .filter(Boolean)
    .join(", ");
  const permissions = approved.map((g) => [...g.operations].sort().join(","));
  const scope =
    new Set(permissions).size > 1
      ? "Access varies by project"
      : approved[0]?.operations.map((op) => operations[op]).join(", ");
  return (
    <section className="agent-card" aria-label={env.name}>
      <div className="agent-row">
        <Icon icon={env.kind === "local" ? LaptopIcon : CloudIcon} />
        <div className="agent-label">
          {compact ? (
            <Button size="sm" variant="tertiary" onClick={() => open("manage")}>
              {env.kind === "local" ? "Local" : "Cloud"} · {env.name}
            </Button>
          ) : (
            <strong>
              {env.kind === "local" ? "Local" : "Cloud"} · {env.name}
            </strong>
          )}
          {names && (
            <span>
              {names}
              {scope && " · " + scope}
            </span>
          )}
          <span>
            {coordinator
              ? env.mode === "scheduled"
                ? "Coordinator · Every 5 minutes"
                : "Coordinator · Webhook"
              : local
                ? "Requires this Mac online"
                : "Requires the paired Mac online"}
          </span>
        </div>
        <span className="agent-state" data-ready={label === "Available"}>
          {label}
        </span>
        {compact ? (
          <Button
            size="sm"
            disabled={env.testPending && !local}
            onClick={() => open("test")}
          >
            Test
          </Button>
        ) : (
          <Button size="sm" onClick={() => open("manage")}>
            Manage
          </Button>
        )}
      </div>
      {env.testPending && !coordinator && (
        <p>
          {local
            ? "Open Test and choose Check runner to finish the requested sign-in check."
            : "Open My Agents on the paired Mac and choose Test, then Check runner."}
        </p>
      )}
      {!compact && (
        <div className="agent-tools">
          {!paused && (
            <>
              <Button
                size="sm"
                disabled={env.testPending && !local}
                onClick={() =>
                  open(coordinator && !env.grants.length ? "access" : "test")
                }
              >
                <Icon size="sm" icon={PlayIcon} /> Test
              </Button>
              <Button size="sm" onClick={() => open("pause")}>
                <Icon size="sm" icon={PauseIcon} /> Pause
              </Button>
            </>
          )}
          {paused && (coordinator || local) && (
            <Button size="sm" onClick={() => open("reconnect")}>
              Reauthorize
            </Button>
          )}
          <Button size="sm" onClick={() => open("access")}>
            Manage access
          </Button>
        </div>
      )}
    </section>
  );
}

export function SettingsAgents({
  directory,
  data,
  projects,
}: {
  directory: Directory;
  data: Registry;
  projects: Project[];
}) {
  const [selected, select] = useState("");
  const [dialog, show] = useState<{
    panel: "connect" | "add" | Panel;
    id?: string;
  }>();
  const current =
    data.agents.find((item) => item.id === selected) ?? data.agents[0];
  const env = current?.environments.find((item) => item.id === dialog?.id);
  const close = () => show(undefined);
  function pick(agent: Agent) {
    select(agent.id);
    close();
  }
  return (
    <>
      <SettingsHeading
        title="My Agents"
        description="Connect once, then choose where each agent can work."
        action={
          <Button variant="primary" onClick={() => show({ panel: "connect" })}>
            <Icon icon={PlusIcon} />
            Connect agent
          </Button>
        }
      />
      <div className="agent-directory">
        {current ? (
          <div className="agent-split">
            <div className="agent-list">
              {data.agents.map((agent) => (
                <Button
                  key={agent.id}
                  variant="secondary"
                  aria-pressed={agent.id === current.id}
                  onClick={() => pick(agent)}
                >
                  <Icon icon={glyphs[agent.provider]} />
                  <span className="agent-label">
                    <strong>{agent.name}</strong>
                    <span>
                      {agent.provider === "grok"
                        ? "Coordinator"
                        : agent.environments.length === 1
                          ? "1 environment"
                          : agent.environments.length + " environments"}
                    </span>
                  </span>
                </Button>
              ))}
            </div>
            <div className="agent-detail">
              <div className="agent-row">
                <h3>{current.name}</h3>
                <Button
                  size="sm"
                  variant="secondary"
                  className="agent-add"
                  onClick={() => show({ panel: "add" })}
                >
                  <Icon icon={PlusIcon} size="sm" />
                  Add environment
                </Button>
              </div>
              {current.environments.map((item) => (
                <EnvironmentCard
                  key={item.id}
                  env={item}
                  data={data}
                  open={(panel) => show({ panel, id: item.id })}
                />
              ))}
              {current.environments.some(
                (e) =>
                  e.testPending || e.grants.some((g) => g.status === "pending"),
              ) && (
                <Button
                  variant="secondary"
                  disabled={directory.loading}
                  onClick={() => void directory.refresh()}
                >
                  Refresh status
                </Button>
              )}
            </div>
          </div>
        ) : (
          <div className="agent-card">
            <strong>Connect your first agent</strong>
            <p>
              Choose a local or cloud environment and give it access to specific
              projects. Your existing Inbox agents keep working.
            </p>
          </div>
        )}
      </div>
      {dialog &&
        (dialog.panel === "connect" || dialog.panel === "add" ? (
          <AgentSetup
            directory={directory}
            data={data}
            existing={dialog.panel === "add" ? current : undefined}
            close={close}
            connected={(id, environment) => {
              select(id);
              show({ id: environment, panel: "access" });
            }}
          />
        ) : (
          env &&
          current && (
            <AgentAccess
              key={env.id}
              directory={directory}
              data={data}
              projects={projects}
              agent={current}
              env={env}
              initial={dialog.panel}
              close={close}
            />
          )
        ))}
    </>
  );
}
