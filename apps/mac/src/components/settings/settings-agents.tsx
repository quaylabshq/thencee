import {
  WorkerApproval,
  WorkerModel,
  useWorkerEdit,
} from "./worker-settings.js";
import { useId, useRef, useState } from "react";
import {
  BotIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  PlusIcon,
  RefreshCwIcon,
  SparklesIcon,
  SquareTerminalIcon,
  WorkflowIcon,
} from "lucide-react";
import type { Project } from "../../types.js";
import { Textarea } from "../ui/textarea.js";
import { Badge } from "../ui/badge.js";
import { Button } from "../ui/button.js";
import { Icon } from "../ui/icon.js";
import { IconButton } from "../ui/icon-button.js";
import { Modal } from "../ui/modal.js";
import {
  agentProviders,
  useAgentChange,
  type Agent,
  type Registry,
  type Directory,
  type Kind,
  type Provider,
} from "./agent-registry.js";
import {
  AgentEnvironment,
  AgentStatus,
  agentSummary,
} from "./agent-environment.js";
import { McpSetup } from "./agent-setup.js";
import { Disclosure } from "./agent-setup-parts.js";
import { AgentWizard } from "./agent-wizard.js";
import { SettingsHeading } from "./settings-shared.js";

const glyphs = {
  codex: SquareTerminalIcon,
  claude: SparklesIcon,
  grok: WorkflowIcon,
  mcp: BotIcon,
};
const providers: Provider[] = ["grok", "codex", "claude"];
function kinds(provider: Provider): Kind[] {
  return provider === "grok" ? ["cloud"] : ["local", "cloud"];
}
function remaining(agent: Agent) {
  return agent.provider === "mcp"
    ? []
    : kinds(agent.provider).filter(
        (kind) => !agent.environments.some((item) => item.kind === kind),
      );
}
function caption(agent: Agent) {
  const { environments } = agent;
  const roles = [
    ...new Set(
      environments.map((env) =>
        env.role === "coordinator" ? "Orchestrator" : "Worker",
      ),
    ),
  ];
  const local = environments.some((env) => env.kind === "local");
  const cloud = environments.some((env) => env.kind === "cloud");
  return [
    ...roles,
    local && cloud ? "Local and cloud" : local ? "Local" : cloud ? "Cloud" : "",
  ]
    .filter(Boolean)
    .join(" · ");
}
function WorkerInstruction({
  agent,
  directory,
  expanded,
}: {
  agent: Agent;
  directory: Directory;
  expanded: boolean;
}) {
  const { submit, busy, error, clear } = useAgentChange(directory);
  const [draft, setDraft] = useState<{ instruction: string; all: boolean }>();
  const [saved, setSaved] = useState(false);
  if (!expanded) return null;
  const { instruction, all } = draft ?? {
    instruction: agent.instruction ?? "",
    all: !!agent.applyToAllWorkers,
  };
  const shared = directory.data?.agents.find(
    (item) => item.applyToAllWorkers && item.id !== agent.id,
  );
  async function save() {
    const confirmed = await submit({
      action: "setWorkerInstruction",
      agentId: agent.id,
      instruction: instruction.trim(),
      applyToAllWorkers: all && !!instruction.trim(),
    });
    if (confirmed) {
      setDraft(undefined);
      setSaved(true);
    }
  }
  return (
    <Disclosure title="Custom instruction">
      <fieldset
        className="agent-form"
        disabled={busy}
        onChange={() => {
          clear();
          setSaved(false);
        }}
      >
        <Textarea
          aria-label="Custom instruction"
          value={instruction}
          rows={3}
          maxLength={2000}
          onChange={(e) => setDraft({ instruction: e.target.value, all })}
        />
        {shared && (
          <p>
            {all && instruction.trim()
              ? "Saving replaces " + shared.name + "’s shared instruction."
              : shared.name + "’s instruction applies to all workers."}
          </p>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="agent-row agent-instruction-actions">
          <label className="agent-check">
            <input
              type="checkbox"
              checked={all}
              onChange={(e) => setDraft({ instruction, all: e.target.checked })}
            />
            Apply to all workers
          </label>
          <span role="status">{busy ? "Saving…" : saved ? "Saved" : ""}</span>
          <Button
            variant="primary"
            disabled={!draft || busy}
            onClick={() => void save()}
          >
            Save
          </Button>
        </div>
      </fieldset>
    </Disclosure>
  );
}

function FolderWorker({
  worker,
  directory,
}: {
  worker: NonNullable<Registry["localExecutors"]>[number];
  directory: Directory;
}) {
  const edit = useWorkerEdit(directory, { executorId: worker.id });
  if (!worker.localSettings) return null;
  const project = directory.data?.projects.find(
    (p) => p.id === worker.projectId,
  );
  return (
    <Disclosure
      title={[worker.name, project?.name].filter(Boolean).join(" · ")}
    >
      <WorkerModel
        account={directory.account}
        provider={worker.provider}
        value={worker.localSettings}
        {...edit}
      />
      <WorkerApproval value={worker.localSettings} {...edit} />
      {edit.error && <p role="alert">{edit.error}</p>}
    </Disclosure>
  );
}

type Setup = { provider: Provider; targets: Kind[]; agentId?: string };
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
  const [selected, select] = useState<string | undefined>(data.agents[0]?.id);
  const [setup, start] = useState<Setup | "picker" | "mcp">();
  const trigger = useRef<HTMLButtonElement | null>(null);
  const connect = useRef<HTMLButtonElement>(null);
  const id = useId();
  const registration = data.inboxRegistrationVersion === 1;
  const list = providers.flatMap((provider) =>
    data.agents.filter((agent) => agent.provider === provider),
  );
  list.push(...data.agents.filter((agent) => agent.provider === "mcp"));
  const choices = providers.flatMap<Agent>((provider) => {
    const found = list.filter((agent) => agent.provider === provider);
    return found.length
      ? found
      : [
          {
            provider,
            id: provider,
            name: agentProviders[provider],
            environments: [],
          },
        ];
  });
  function close(agentId?: string) {
    if (agentId) select(agentId);
    start(undefined);
  }
  function add(item: Agent) {
    if (item.provider === "mcp") return;
    const missing = remaining(item);
    start({
      provider: item.provider,
      agentId: item.environments.length ? item.id : undefined,
      // A worker can have several independent cloud environments.
      targets: missing.includes("cloud") ? missing : kinds(item.provider),
    });
  }
  function returnFocus(event: Event) {
    event.preventDefault();
    (trigger.current?.isConnected ? trigger.current : connect.current)?.focus({
      preventScroll: true,
    });
  }
  return (
    <>
      <SettingsHeading
        title={
          <span className="agent-row">
            My Agents<Badge variant="quiet">Experimental</Badge>
          </span>
        }
        action={
          <span className="agent-row">
            <IconButton
              size="sm"
              icon={RefreshCwIcon}
              variant="tertiary"
              title="Refresh status"
              aria-label="Refresh status"
              aria-busy={directory.loading}
              disabled={directory.loading}
              onClick={() => void directory.refresh()}
            />
            <Button
              ref={connect}
              variant="primary"
              aria-haspopup="dialog"
              onClick={(event) => {
                trigger.current = event.currentTarget;
                start("picker");
              }}
            >
              <Icon icon={PlusIcon} size="sm" />
              Connect agent
            </Button>
          </span>
        }
      />
      <nav className="agent-directory" aria-label="Choose agent">
        {!list.length && !data.localExecutors?.some((w) => w.localSettings) && (
          <p>No agents connected.</p>
        )}
        {data.localExecutors?.map((worker) => (
          <FolderWorker key={worker.id} worker={worker} directory={directory} />
        ))}
        {list.map((item) => {
          const expanded = selected === item.id;
          const region = id + "-" + item.id;
          return (
            <div key={item.id}>
              <Button
                className="agent-summary"
                aria-expanded={expanded}
                aria-controls={region}
                onClick={() => select(expanded ? undefined : item.id)}
              >
                <Icon icon={glyphs[item.provider]} />
                <span className="agent-label">
                  <strong>{item.name}</strong>
                  <span>{caption(item)}</span>
                </span>
                {(!expanded || item.environments.length !== 1) && (
                  <AgentStatus
                    label={agentSummary(item, expanded, registration)}
                  />
                )}
                <Icon
                  icon={expanded ? ChevronDownIcon : ChevronRightIcon}
                  size="sm"
                  variant="secondary"
                />
              </Button>
              <div id={region} hidden={!expanded} className="agent-detail">
                {expanded &&
                  item.environments.map((env) => (
                    <AgentEnvironment
                      key={env.id}
                      env={env}
                      inbox={inbox}
                      agent={item}
                      data={data}
                      directory={directory}
                      projects={projects}
                    />
                  ))}
                {registration &&
                  item.environments.some((env) => env.role === "executor") && (
                    <WorkerInstruction
                      agent={item}
                      directory={directory}
                      expanded={expanded}
                    />
                  )}
                {expanded && item.provider !== "mcp" && (
                  <Button
                    size="sm"
                    onClick={(event) => {
                      trigger.current = event.currentTarget;
                      add(item);
                    }}
                  >
                    <Icon icon={PlusIcon} size="sm" />
                    Add environment
                  </Button>
                )}
              </div>
            </div>
          );
        })}
      </nav>
      {setup === "picker" && (
        <Modal
          title="Choose an agent"
          className="agent-dialog"
          onClose={() => close()}
          onCloseAutoFocus={returnFocus}
        >
          <div className="agent-fields">
            {choices.map((item) => {
              const missing = remaining(item).length;
              return (
                <div className="agent-row" key={item.id}>
                  <Icon icon={glyphs[item.provider]} />
                  <span className="agent-label">{item.name}</span>
                  <Button
                    size="sm"
                    onClick={() => (missing ? add(item) : close(item.id))}
                  >
                    {!item.environments.length
                      ? "Connect"
                      : missing
                        ? "Add environment"
                        : "Manage"}
                  </Button>
                </div>
              );
            })}
            {registration && (
              <div className="agent-row">
                <Icon icon={BotIcon} />
                <span className="agent-label">Other MCP agents</span>
                <Button size="sm" onClick={() => start("mcp")}>
                  Connect
                </Button>
              </div>
            )}
          </div>
        </Modal>
      )}
      {setup === "mcp" && (
        <McpSetup
          data={data}
          directory={directory}
          close={close}
          returnFocus={returnFocus}
        />
      )}
      {setup && typeof setup === "object" && (
        <AgentWizard
          key={setup.agentId ?? setup.provider}
          provider={setup.provider}
          targets={setup.targets}
          existing={data.agents.find((a) => a.id === setup.agentId)}
          directory={directory}
          data={data}
          projects={projects}
          inbox={inbox}
          close={close}
          returnFocus={returnFocus}
          addWorker={() => start("picker")}
        />
      )}
    </>
  );
}
