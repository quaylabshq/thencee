import { useState } from "react";
import {
  ChevronDownIcon,
  CloudIcon,
  InboxIcon,
  LaptopIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  SlidersHorizontalIcon,
  SparklesIcon,
  SquareTerminalIcon,
  WorkflowIcon,
} from "lucide-react";
import type { Project } from "../../types.js";
import { Textarea } from "../ui/textarea.js";
import { Badge } from "../ui/badge.js";
import { Button } from "../ui/button.js";
import { Icon } from "../ui/icon.js";
import { operations } from "../platform/agent-operations.js";
import {
  agentProviders,
  useAgentChange,
  type Agent,
  type Environment,
  type Registry,
  type Directory,
  type Kind,
  type Provider,
} from "./agent-registry.js";
import { Instructions } from "./agent-setup.js";
import { AgentWizard } from "./agent-wizard.js";
import { SettingsHeading } from "./settings-shared.js";
import { Notice } from "./agent-setup-parts.js";
import { AgentAccess, type Panel } from "./agent-access.js";

const glyphs = {
  codex: SquareTerminalIcon,
  claude: SparklesIcon,
  grok: WorkflowIcon,
  mcp: WorkflowIcon,
};
const providers: Provider[] = ["grok", "codex", "claude"];
function kinds(provider: Provider): Kind[] {
  return provider === "grok" ? ["cloud"] : ["local", "cloud"];
}
function available(env: Environment, mcp: boolean, registration: boolean) {
  if (env.status === "paused") return "Paused";
  if (env.testPending)
    return env.role === "executor" ? "Check requested" : "Testing…";
  if (
    mcp &&
    (env.status !== "verified" ||
      !env.grants.some(
        (g) =>
          g.status === "verified" &&
          (env.role !== "coordinator" || g.inboxDelegation),
      ))
  )
    return "Messaging only";
  if (env.status !== "verified")
    return env.status === "pending" ? "Needs test" : "Needs attention";
  if (!env.grants.length) return "Add project";
  if (registration && !mcp && env.role === "executor" && env.kind === "cloud")
    return "Private requests only";
  if (
    registration &&
    env.role === "coordinator" &&
    !env.grants.some((g) => g.status === "verified" && g.inboxDelegation)
  )
    return "Needs Inbox access";
  if (
    registration &&
    env.role === "executor" &&
    env.grants.every((g) => g.inboxThreads === false)
  )
    return "Private requests only";
  if (
    env.grants.some(
      (g) =>
        g.status === "verified" &&
        ((env.role === "coordinator" && env.mode !== "bridge") || g.online),
    )
  )
    return !mcp &&
      env.kind === "cloud" &&
      env.role === "executor" &&
      env.grants.every((g) =>
        g.operations.every((op) => op === "review" || op === "investigate"),
      )
      ? "Read-only"
      : "Available";
  if (env.grants.some((g) => g.status === "pending"))
    return env.role === "coordinator" ? "Needs test" : "Needs approval";
  return env.grants.some((g) => g.status === "verified")
    ? "Offline"
    : "Check access";
}
function EnvironmentCard({
  env,
  data,
  mcp,
  open,
}: {
  env: Environment;
  data: Registry;
  mcp: boolean;
  open: (panel: Panel) => void;
}) {
  const [details, show] = useState(false);
  const paired = data.localEnvironments.find((item) => item.id === env.id);
  const coordinator = env.role === "coordinator",
    paused = env.status === "paused",
    label = available(env, mcp, data.inboxRegistrationVersion === 1);
  const approved = env.grants.filter((g) => g.status === "verified");
  const names = approved
    .map((g) => data.projects.find((p) => p.id === g.projectId)?.name)
    .filter(Boolean)
    .join(", ");
  const scope = mcp
    ? "Inbox worker"
    : new Set(approved.map((g) => [...g.operations].sort().join(","))).size > 1
      ? "Access varies by project"
      : approved[0]?.operations.map((op) => operations[op]).join(" · ");
  const trigger =
    env.mode === "bridge"
      ? "Local bridge"
      : env.mode === "scheduled"
        ? "Every 5 minutes"
        : "Webhook";
  const local =
    mcp || (coordinator ? env.mode !== "bridge" || !!paired : !!paired);
  return (
    <section className="agent-card" aria-label={env.name}>
      <div className="agent-row">
        <Icon icon={env.kind === "local" ? LaptopIcon : CloudIcon} />
        <div className="agent-label">
          <strong>
            {env.kind === "local" ? "Local" : "Cloud"} · {env.name}
          </strong>
          <span>
            {[names, coordinator ? "Coordinate only · " + trigger : scope]
              .filter(Boolean)
              .join(" · ")}
          </span>
          {!mcp && (!coordinator || env.mode === "bridge") && (
            <span>Requires {paired ? "this" : "the paired"} Mac online</span>
          )}
        </div>
        <span
          className="agent-state"
          data-ready={label === "Available" || label === "Read-only"}
        >
          {label}
        </span>
        <Button
          aria-expanded={details}
          size="sm"
          onClick={() => show(!details)}
        >
          {details ? "Close" : "Manage"}
          <Icon icon={ChevronDownIcon} size="sm" />
        </Button>
      </div>
      {details && (
        <div className="agent-inset">
          <p>
            {mcp
              ? "Approve a project and test pickup through MCP."
              : coordinator
                ? "Delegate only to approved workers."
                : paired
                  ? "Use the paired account. Changing computers or cloud environments requires a new connection."
                  : "Open My Agents on the paired Mac to approve access."}
          </p>
          {paired?.cloudEnvironment && <p>{paired.cloudEnvironment}</p>}
          {env.lastVerifiedAt && (
            <p>
              Last connection check ·{" "}
              {new Date(env.lastVerifiedAt).toLocaleString()}
            </p>
          )}
          <div className="agent-row">
            {local && !mcp && (
              <Button
                variant="tertiary"
                onClick={() => open(paused ? "reconnect" : "pause")}
              >
                {coordinator ? "Change trigger" : "Reconnect"}
              </Button>
            )}
            <Button
              variant="tertiary"
              className="agent-danger"
              onClick={() => open("revoke")}
            >
              Disconnect
            </Button>
          </div>
        </div>
      )}
      {env.testPending && !coordinator && (
        <p>
          {mcp
            ? "Refresh status after your worker replies to the test task."
            : local
              ? "Choose Test, then Check runner to finish the requested sign-in check."
              : "Open My Agents on the paired Mac and choose Test, then Check runner."}
        </p>
      )}
      <div className="agent-tools">
        <Button
          size="sm"
          disabled={
            paused ||
            (!!env.testPending && (coordinator || mcp || !local)) ||
            (coordinator && !local)
          }
          onClick={() =>
            open((coordinator || mcp) && !env.grants.length ? "access" : "test")
          }
        >
          <Icon size="sm" icon={PlayIcon} />
          Test
        </Button>
        {paused ? (
          <Button size="sm" disabled={!local} onClick={() => open("reconnect")}>
            <Icon icon={PlayIcon} size="sm" />
            Resume
          </Button>
        ) : (
          <Button size="sm" onClick={() => open("pause")}>
            <Icon size="sm" icon={PauseIcon} />
            Pause
          </Button>
        )}
        <Button
          size="sm"
          className="agent-quiet"
          onClick={() => open("access")}
        >
          <Icon icon={SlidersHorizontalIcon} size="sm" />
          Manage access
        </Button>
      </div>
    </section>
  );
}
function WorkerInstruction({
  agent,
  directory,
}: {
  agent: Agent;
  directory: Directory;
}) {
  const { submit, busy, error, clear } = useAgentChange(directory);
  const [draft, setDraft] = useState<{ instruction: string; all: boolean }>();
  const { instruction, all } = draft ?? {
    instruction: agent.instruction ?? "",
    all: !!agent.applyToAllWorkers,
  };
  const shared = directory.data?.agents.find(
    (item) => item.applyToAllWorkers && item.id !== agent.id,
  );
  return (
    <details
      className="agent-inset"
      onToggle={({ currentTarget }) => {
        if (currentTarget.open)
          currentTarget.scrollIntoView({ block: "nearest" });
      }}
    >
      <summary>
        <strong>Custom instruction</strong> (optional)
      </summary>
      <fieldset className="agent-form" disabled={busy} onChange={clear}>
        <Textarea
          aria-label="Custom instruction"
          value={instruction}
          rows={2}
          maxLength={2000}
          onChange={(e) => setDraft({ instruction: e.target.value, all })}
        />
        <div className="agent-row">
          <label className="agent-check">
            <input
              type="checkbox"
              checked={all}
              onChange={(e) => setDraft({ instruction, all: e.target.checked })}
            />
            Apply to all workers
          </label>
          <Button
            variant="primary"
            disabled={!draft || busy}
            onClick={async () => {
              if (
                await submit({
                  action: "setWorkerInstruction",
                  agentId: agent.id,
                  instruction: instruction.trim(),
                  applyToAllWorkers: all && !!instruction.trim(),
                })
              )
                setDraft(undefined);
            }}
          >
            Save
          </Button>
        </div>
        {shared && (
          <p>
            {shared.name} has an instruction that currently applies to all
            workers.
          </p>
        )}
        {error && <p role="alert">{error}</p>}
      </fieldset>
    </details>
  );
}

export function SettingsAgents({
  directory,
  data,
  projects,
  inbox,
}: {
  directory: Directory;
  data: Registry;
  projects: Project[];
  inbox?: () => void;
}) {
  const [selected, select] = useState(data.agents[0]?.id ?? "grok");
  const [picker, choose] = useState(false);
  const [setup, start] = useState<{
    provider: Provider;
    targets: Kind[];
    agentId?: string;
  }>();
  const [dialog, show] = useState<{ id: string; panel: Panel }>();
  const registration = data.inboxRegistrationVersion === 1;
  const list: Agent[] = providers.flatMap((provider) => {
    const records = data.agents.filter((a) => a.provider === provider);
    return records.length
      ? records
      : [
          {
            provider,
            id: provider,
            name: agentProviders[provider],
            environments: [],
          },
        ];
  });
  list.push(...data.agents.filter((agent) => agent.provider === "mcp"));
  const current =
    list.find((a) => a.id === selected) ??
    list.find((a) => a.provider === selected) ??
    list[0];
  const { provider, environments } = current;
  const active = data.agents.find((a) => a.id === current.id);
  const env = environments.find((item) => item.id === dialog?.id);
  const connected = data.agents.filter((agent) =>
    agent.environments.some(
      (e) =>
        !!e.lastVerifiedAt || e.status === "verified" || e.status === "paused",
    ),
  ).length;
  const remaining = (item: Agent) =>
    item.provider === "mcp"
      ? []
      : kinds(item.provider).filter(
          (k) => !item.environments.some((e) => e.kind === k),
        );
  const all = !registration && list.every((item) => !remaining(item).length);
  function pick(id: string) {
    select(id);
    choose(false);
    show(undefined);
    start(undefined);
  }
  function add(item: typeof current) {
    pick(item.id);
    if (item.provider === "mcp") return;
    const missing = remaining(item);
    start({
      provider: item.provider,
      agentId: item.environments.length ? item.id : undefined,
      targets: missing.length ? missing : kinds(item.provider),
    });
  }
  const wizard =
    setup ??
    (provider !== "mcp" && (!active || selected === provider)
      ? { provider, targets: kinds(provider), agentId: undefined }
      : undefined);
  const worker = list.find((a) => a.provider === "codex");
  return (
    <>
      <SettingsHeading
        title={
          <span className="agent-row">
            My Agents
            <Badge variant="quiet">Experimental</Badge>
          </span>
        }
        description="Connect once, then choose where each agent can work."
        action={
          all && inbox ? (
            <Button variant="primary" onClick={inbox}>
              Try in Inbox
            </Button>
          ) : (
            <span className="agent-row">
              {inbox && (
                <Button size="sm" onClick={inbox}>
                  <Icon icon={InboxIcon} size="sm" />
                  Inbox
                </Button>
              )}
              <Button
                className="agent-picker-toggle"
                variant="primary"
                aria-expanded={picker}
                onClick={() => choose(!picker)}
              >
                {!picker && <Icon icon={PlusIcon} />}
                {picker ? "Cancel" : "Connect agent"}
              </Button>
            </span>
          )
        }
      />
      <div className="agent-directory">
        <div className="agent-split">
          <nav className="agent-list" aria-label="Choose agent">
            {list.map((item) => {
              const envs = item.environments,
                checked = envs.some(
                  (e) =>
                    e.status === "verified" ||
                    e.status === "paused" ||
                    e.lastVerifiedAt,
                );
              return (
                <Button
                  key={item.id}
                  aria-pressed={current.id === item.id}
                  onClick={() => pick(item.id)}
                >
                  <span className="agent-label">
                    <strong>{item.name}</strong>
                    <span>
                      {current.id === item.id &&
                      wizard &&
                      !picker &&
                      !envs.length
                        ? "Setup in progress"
                        : !envs.length
                          ? item.provider === "grok"
                            ? "Cloud coordinator"
                            : "Local and cloud"
                          : item.provider === "mcp"
                            ? envs[0].role === "coordinator"
                              ? "Orchestrator"
                              : "Worker"
                            : !checked
                              ? "Setup in progress"
                              : item.provider === "grok"
                                ? "Coordinator"
                                : envs.length > 1
                                  ? envs.length + " environments"
                                  : envs[0].kind === "local"
                                    ? "Local"
                                    : "Cloud"}
                    </span>
                  </span>
                </Button>
              );
            })}
            <div className="agent-count agent-rule">
              <div className="agent-row">
                <span>Connected</span>
                <span>
                  {connected} of {list.length}
                </span>
              </div>
              <progress
                max={list.length}
                value={connected}
                aria-label="Connected providers"
              />
              <p>
                {connected === list.length
                  ? "Choose your agents in Inbox."
                  : connected
                    ? "Use one worker or connect a team."
                    : "Start with a single worker or a team."}
              </p>
            </div>
          </nav>
          <div className="agent-detail">
            {picker ? (
              <>
                <h3>Connect agent</h3>
                <section className="agent-card">
                  <div>
                    <h4>Choose an agent</h4>
                    <p>Add a connection or open an existing one.</p>
                  </div>
                  {registration && (
                    <div className="agent-inset">
                      <strong>Connect through MCP</strong>
                      <p>
                        Paste a setup prompt into a compatible agent. Approve
                        Inbox and Inbox management, then refresh here to grant
                        project access and test pickup.
                      </p>
                      <div className="agent-row">
                        <Instructions
                          value={data.mcpOrchestratorSetupPrompt}
                          label="Copy orchestrator prompt"
                        />
                        <Instructions
                          value={data.mcpWorkerSetupPrompt}
                          label="Copy worker prompt"
                        />
                        <Button
                          size="sm"
                          disabled={directory.loading}
                          onClick={() => void directory.refresh()}
                        >
                          Refresh status
                        </Button>
                      </div>
                    </div>
                  )}
                  {list.map((item) => (
                    <div key={item.id} className="agent-row agent-rule">
                      <Icon icon={glyphs[item.provider]} />
                      <div className="agent-label">
                        <strong>{item.name}</strong>
                        <span>
                          {item.provider === "mcp"
                            ? "Connected via MCP"
                            : item.provider === "grok"
                              ? "Cloud coordinator"
                              : "Local and cloud"}
                        </span>
                      </div>
                      <Button
                        onClick={() =>
                          remaining(item).length ? add(item) : pick(item.id)
                        }
                      >
                        {!item.environments.length
                          ? "Connect"
                          : remaining(item).length
                            ? "Add environment"
                            : "Manage"}
                      </Button>
                    </div>
                  ))}
                </section>
              </>
            ) : wizard ? (
              <AgentWizard
                key={wizard.agentId ?? wizard.provider + selected}
                provider={wizard.provider}
                targets={wizard.targets}
                existing={data.agents.find((a) => a.id === wizard.agentId)}
                directory={directory}
                data={data}
                projects={projects}
                inbox={inbox}
                close={(id) => {
                  if (id && data.agents.some((a) => a.id === id)) pick(id);
                  else {
                    pick(current.id);
                    choose(!active);
                  }
                }}
                addWorker={() => worker && pick(worker.id)}
              />
            ) : (
              <>
                <div className="agent-row">
                  <h3>{current.name}</h3>
                </div>
                {environments.map((item) => (
                  <EnvironmentCard
                    key={item.id}
                    env={item}
                    mcp={provider === "mcp"}
                    data={data}
                    open={(panel) => show({ id: item.id, panel })}
                  />
                ))}
                {registration &&
                  active &&
                  environments.some((env) => env.role === "executor") && (
                    <WorkerInstruction
                      key={active.id}
                      agent={active}
                      directory={directory}
                    />
                  )}
                <div className="agent-row">
                  {provider !== "mcp" && (
                    <Button onClick={() => add(current)}>
                      <Icon icon={PlusIcon} size="sm" />
                      Add environment
                    </Button>
                  )}
                  <Button
                    variant="tertiary"
                    disabled={directory.loading}
                    onClick={() => void directory.refresh()}
                  >
                    Refresh status
                  </Button>
                </div>
                <Notice>
                  {provider === "grok"
                    ? "Only approved workers can do the work."
                    : "Only your approved projects can use these connections."}
                </Notice>
              </>
            )}
          </div>
        </div>
      </div>
      {dialog && env && active && (
        <AgentAccess
          key={env.id}
          directory={directory}
          data={data}
          projects={projects}
          agent={active}
          env={env}
          initial={dialog.panel}
          close={() => show(undefined)}
        />
      )}
    </>
  );
}
