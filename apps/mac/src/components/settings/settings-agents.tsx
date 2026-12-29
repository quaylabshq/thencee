import { useState, useSyncExternalStore } from "react";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  CircleCheckIcon,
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
import { Button } from "../ui/button.js";
import { Icon } from "../ui/icon.js";
import { operations } from "../platform/agent-operations.js";
import {
  agentProviders,
  type Environment,
  type Registry,
  type Directory,
  type Kind,
  type Provider,
} from "./agent-registry.js";
import { CoordinatorPermissions } from "./coordinator-permissions.js";
import { AgentWizard } from "./agent-wizard.js";
import { Notice } from "./agent-setup-parts.js";
import { AgentAccess, type Panel } from "./agent-access.js";

const glyphs = {
  codex: SquareTerminalIcon,
  claude: SparklesIcon,
  grok: WorkflowIcon,
};
const providers: Provider[] = ["grok", "codex", "claude"];
function kinds(provider: Provider): Kind[] {
  return provider === "grok" ? ["cloud"] : ["local", "cloud"];
}
function available(env: Environment) {
  if (env.status === "paused") return "Paused";
  if (env.testPending)
    return env.role === "executor" ? "Check requested" : "Testing…";
  if (env.status !== "verified")
    return env.status === "pending" ? "Needs test" : "Needs attention";
  if (!env.grants.length) return "Add project";
  if (
    env.grants.some(
      (g) =>
        g.status === "verified" &&
        ((env.role === "coordinator" && env.mode !== "bridge") || g.online),
    )
  )
    return env.kind === "cloud" && env.role === "executor"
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
  directory,
  open,
}: {
  env: Environment;
  directory: Directory;
  data: Registry;
  open: (panel: Panel) => void;
}) {
  const [details, show] = useState(false);
  const paired = data.localEnvironments.find((item) => item.id === env.id);
  const coordinator = env.role === "coordinator",
    paused = env.status === "paused",
    label = available(env);
  const connection =
    coordinator &&
    data.connections.find(
      (c) =>
        c.id === env.connectionId &&
        c.role === "coordinator" &&
        c.agentPrepared &&
        Array.isArray(c.dataTypes),
    );
  const approved = env.grants.filter((g) => g.status === "verified");
  const names = approved
    .map((g) => data.projects.find((p) => p.id === g.projectId)?.name)
    .filter(Boolean)
    .join(", ");
  const scope =
    new Set(approved.map((g) => [...g.operations].sort().join(","))).size > 1
      ? "Access varies by project"
      : approved[0]?.operations.map((op) => operations[op]).join(" · ");
  const trigger =
    env.mode === "bridge"
      ? "Local bridge"
      : env.mode === "scheduled"
        ? "Every 5 minutes"
        : "Webhook";
  const local = coordinator ? env.mode !== "bridge" || !!paired : !!paired;
  return (
    <section className="agent-card" aria-label={env.name}>
      <div className="agent-row">
        <Icon icon={env.kind === "local" ? LaptopIcon : CloudIcon} />
        <div className="agent-label">
          <strong>
            {env.kind === "local" ? "Local" : "Cloud"} · {env.name}
          </strong>
          <span>
            {connection && connection.dataTypes
              ? [names && "Delegates in " + names, trigger]
                  .filter(Boolean)
                  .join(" · ")
              : [names, coordinator ? "Coordinate only · " + trigger : scope]
                  .filter(Boolean)
                  .join(" · ")}
          </span>
          {(!coordinator || env.mode === "bridge") && (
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
      {connection && connection.dataTypes && (
        <CoordinatorPermissions
          key={connection.id}
          directory={directory}
          connectionId={connection.id}
          dataTypes={connection.dataTypes}
          projects={connection.projectIds.map(
            (id) =>
              data.projects.find((p) => p.id === id)?.name ??
              "Unavailable project",
          )}
          paused={paused}
        />
      )}
      {details && (
        <div className="agent-inset">
          <p>
            {coordinator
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
            {local && (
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
          {local
            ? "Choose Test, then Check runner to finish the requested sign-in check."
            : "Open My Agents on the paired Mac and choose Test, then Check runner."}
        </p>
      )}
      <div className="agent-tools">
        <Button
          size="sm"
          disabled={
            paused ||
            (!!env.testPending && (coordinator || !local)) ||
            (coordinator && !local)
          }
          onClick={() =>
            open(coordinator && !env.grants.length ? "access" : "test")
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
function watchTheme(refresh: () => void) {
  const media = window.matchMedia("(prefers-color-scheme: light)");
  media.addEventListener("change", refresh);
  return () => media.removeEventListener("change", refresh);
}
function panelTheme(): "light" | "dark" {
  return window.matchMedia("(prefers-color-scheme: light)").matches
    ? "light"
    : "dark";
}
export function SettingsAgents({
  directory,
  data,
  projects,
  inbox,
  back,
}: {
  directory: Directory;
  data: Registry;
  projects: Project[];
  inbox?: () => void;
  back: () => void;
}) {
  const theme = useSyncExternalStore(watchTheme, panelTheme);
  const [selected, select] = useState(data.agents[0]?.id ?? "grok");
  const [picker, choose] = useState(false);
  const [setup, start] = useState<{
    provider: Provider;
    targets: Kind[];
    agentId?: string;
  }>();
  const [dialog, show] = useState<{ id: string; panel: Panel }>();
  const list = providers.flatMap((provider) => {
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
  const current =
    list.find((a) => a.id === selected) ??
    list.find((a) => a.provider === selected) ??
    list[0];
  const { provider, environments } = current;
  const active = data.agents.find((a) => a.id === current.id);
  const env = environments.find((item) => item.id === dialog?.id);
  const connected = providers.filter((p) =>
    list.some(
      (a) =>
        a.provider === p &&
        a.environments.some(
          (e) =>
            !!e.lastVerifiedAt ||
            e.status === "verified" ||
            e.status === "paused",
        ),
    ),
  ).length;
  const remaining = (item: typeof current) =>
    kinds(item.provider).filter(
      (k) => !item.environments.some((e) => e.kind === k),
    );
  const all = list.every((item) => !remaining(item).length);
  function pick(id: string) {
    select(id);
    choose(false);
    show(undefined);
    start(undefined);
  }
  function add(item: typeof current) {
    pick(item.id);
    const missing = remaining(item);
    start({
      provider: item.provider,
      agentId: item.environments.length ? item.id : undefined,
      targets: missing.length ? missing : kinds(item.provider),
    });
  }
  const wizard =
    setup ??
    (!active || selected === provider
      ? { provider, targets: kinds(provider), agentId: undefined }
      : undefined);
  const worker = list.find((a) => a.provider === "codex");
  return (
    <>
      <div className="agent-crumb" data-theme={theme}>
        <Button size="sm" className="agent-quiet" onClick={back}>
          Settings
        </Button>
        <Icon icon={ChevronRightIcon} size="sm" />
        <span>My Agents</span>
        {inbox && (
          <Button size="sm" onClick={inbox}>
            <Icon icon={InboxIcon} size="sm" />
            Inbox
          </Button>
        )}
      </div>
      <div className="agent-directory" data-theme={theme}>
        <div className="agent-row agent-title">
          <div className="agent-label">
            <div className="agent-row">
              <h2>My Agents</h2>
              <span className="agent-pill">Experimental</span>
            </div>
            <p>Connect once, then choose where each agent can work.</p>
          </div>
          {all && inbox ? (
            <Button variant="primary" onClick={inbox}>
              Try in Inbox
            </Button>
          ) : (
            <Button variant="primary" onClick={() => choose(!picker)}>
              <Icon icon={PlusIcon} />
              {picker ? "Cancel" : "Connect agent"}
            </Button>
          )}
        </div>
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
                  <Icon icon={glyphs[item.provider]} />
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
                  <Icon
                    size="sm"
                    className={
                      envs.some((e) =>
                        ["Available", "Read-only"].includes(available(e)),
                      )
                        ? "agent-ok"
                        : ""
                    }
                    icon={
                      checked
                        ? CircleCheckIcon
                        : current.id === item.id
                          ? ChevronRightIcon
                          : PlusIcon
                    }
                  />
                </Button>
              );
            })}
            <div className="agent-count agent-rule">
              <div className="agent-row">
                <span>Connected</span>
                <span>{connected} of 3</span>
              </div>
              <progress
                max={3}
                value={connected}
                aria-label="Connected providers"
              />
              <p>
                {connected === 3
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
                  {list.map((item) => (
                    <div key={item.id} className="agent-row agent-rule">
                      <Icon icon={glyphs[item.provider]} />
                      <div className="agent-label">
                        <strong>{item.name}</strong>
                        <span>
                          {item.provider === "grok"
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
                    data={data}
                    directory={directory}
                    open={(panel) => show({ id: item.id, panel })}
                  />
                ))}
                <div className="agent-row">
                  <Button onClick={() => add(current)}>
                    <Icon icon={PlusIcon} size="sm" />
                    Add environment
                  </Button>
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
          theme={theme}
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
