import { useState } from "react";
import { inboxRequest } from "../platform/inbox-command.js";
import { CircleCheckIcon, CloudIcon, LaptopIcon, PlusIcon } from "lucide-react";
import { createRequestId } from "../../lib/request-id.js";
import type { Project } from "../../types.js";
import { Badge } from "../ui/badge.js";
import { Button } from "../ui/button.js";
import { Icon } from "../ui/icon.js";
import {
  agentProviders,
  type Agent,
  type Directory,
  type Kind,
  type Provider,
  type Registry,
} from "./agent-registry.js";
import { Connector, Instructions } from "./agent-setup.js";
import {
  AccessChoices,
  emptyPlan,
  ready,
  selectedFolder,
  workLabels,
  type Plan,
} from "./agent-setup-access.js";
import {
  CheckRow,
  EnvironmentIcon,
  Foot,
  Notice,
  Pick,
  Steps,
  environmentTitle,
  toggle,
} from "./agent-setup-parts.js";
import { AgentLink } from "./agent-link.js";
import { AgentTrigger, emptyTrigger } from "./agent-trigger.js";
import { useAgentSetup } from "./use-agent-setup.js";
import { homeRelativePath } from "../projects/project-sources.js";

export function AgentWizard({
  provider,
  existing,
  targets,
  data,
  directory,
  projects,
  close,
  inbox,
  addWorker,
}: {
  provider: Provider;
  existing?: Agent;
  targets: Kind[];
  data: Registry;
  directory: Directory;
  projects: Project[];
  close: (id?: string) => void;
  inbox?: () => void;
  addWorker: () => void;
}) {
  const [previewError, setPreviewError] = useState(false);
  const [agentId] = useState(() => existing?.id ?? createRequestId());
  const [selected, select] = useState(targets),
    [step, go] = useState(0);
  const [plans, setPlans] = useState(() => ({
    local: emptyPlan(provider, "local"),
    cloud: emptyPlan(provider, "cloud"),
  }));
  const [link, open] = useState<Kind>(),
    [isolate, confirm] = useState(false);
  const [destinations, dest] = useState<Kind[]>([]);
  const [trigger, changeTrigger] = useState(emptyTrigger);
  const name = agentProviders[provider],
    coordinator = provider === "grok";
  function update(kind: Kind, patch: Partial<Plan>) {
    setPlans((rows) => ({ ...rows, [kind]: { ...rows[kind], ...patch } }));
  }
  const test = useAgentSetup({
    directory,
    data,
    projects,
    agentId,
    provider,
    selected,
    plans,
    destinations,
    trigger,
  });
  const back = () => go(step - 1),
    next = () => go(step + 1);
  const connector = data.connections.find(
    (c) =>
      c.agentEligible && c.agentPrepared && c.id === plans.cloud.connectionId,
  );
  const valid =
    selected.every((kind) => ready(data, projects, plans[kind], coordinator)) &&
    (!coordinator || (!!connector && isolate && destinations.length > 0));
  const access = (kind: Kind) => (
    <AccessChoices
      key={kind}
      data={data}
      projects={projects}
      provider={provider}
      kind={kind}
      plan={plans[kind]}
      update={(patch) => update(kind, patch)}
    />
  );
  const environment = (kind: Kind) => environmentTitle(provider, kind);
  const worker = data.agents.some((agent) =>
    agent.environments.some(
      (env) =>
        env.role === "executor" &&
        env.grants.some((g) => g.status === "verified"),
    ),
  );
  const finish = () => close(agentId);
  function content() {
    if (test.saved)
      return (
        <>
          <div className="agent-row">
            <Icon icon={CircleCheckIcon} className="agent-ok" size="lg" />
            <div className="agent-label">
              <strong>{name} connected</strong>
              <span>
                Saved to My Agents. Future requests reuse this connection.
              </span>
            </div>
          </div>
          {selected.map((kind) => (
            <div className="agent-row agent-rule" key={kind}>
              <EnvironmentIcon kind={kind} />
              <div className="agent-label">
                <strong>
                  {environment(kind)} ·{" "}
                  {coordinator
                    ? "Coordinate only"
                    : plans[kind].operations
                        .map((op) => workLabels[op])
                        .join(" · ")}
                </strong>
                <span>
                  {plans[kind].scopes
                    .map(
                      (s) =>
                        data.projects.find((p) => p.id === s.projectId)?.name,
                    )
                    .join(", ")}{" "}
                  ·{" "}
                  {coordinator && trigger.mode !== "bridge"
                    ? "Cloud pickup"
                    : "Requires this Mac online"}
                </span>
              </div>
            </div>
          ))}
          <Notice>
            {coordinator && !worker
              ? "Connect a worker before delegating. Grokbot never takes over technical work."
              : coordinator
                ? "Choose a worker in Inbox."
                : "Your runner was checked. Only a completed assignment with evidence confirms execution."}
          </Notice>
          <div className="agent-tools">
            <Button variant="tertiary" onClick={finish}>
              Manage connection
            </Button>
            {coordinator && !worker ? (
              <Button variant="primary" onClick={addWorker}>
                <Icon icon={PlusIcon} />
                Set up Codex
              </Button>
            ) : (
              inbox && (
                <Button variant="primary" onClick={inbox}>
                  Try in Inbox
                </Button>
              )
            )}
          </div>
        </>
      );
    if (test.approving)
      return (
        <>
          <h4>
            {test.unavailable
              ? "Project access changed"
              : "Waiting for approval"}
          </h4>
          <Notice>
            {test.unavailable
              ? "An environment or permission is unavailable. Open Manage connection to check access before trying again."
              : "This Mac is confirming folder access for each project. Keep Thencee open. You can check each approval in Manage connection."}
          </Notice>
          <div className="agent-tools">
            <Button variant="tertiary" onClick={finish}>
              Manage connection
            </Button>
            <Button variant="primary" onClick={() => void directory.refresh()}>
              Refresh status
            </Button>
          </div>
        </>
      );
    if (step === 3) {
      const pending = test.waiting && !test.failed && !test.passed;
      return (
        <>
          <div>
            <h4>
              {test.passed
                ? coordinator
                  ? "Pickup verified"
                  : "Runner checks passed"
                : test.running
                  ? "Checking the connection…"
                  : pending
                    ? "Waiting for unattended pickup"
                    : "Verify before saving"}
            </h4>
            <p>
              {coordinator
                ? "Run test grants coordination access and starts a real pickup challenge for each project. The routine may use your plan allowance. No worker starts."
                : "Run test registers the selected runners and checks their sign-ins. Save connection grants folder access. No provider job runs during this check."}
            </p>
          </div>
          {selected.map((kind) => (
            <div key={kind} className="agent-inset">
              <CheckRow
                ok={coordinator ? test.passed : test.checked.includes(kind)}
              >
                <strong>
                  {environment(kind)} ·{" "}
                  {coordinator
                    ? trigger.mode === "scheduled"
                      ? "Every 5 minutes"
                      : trigger.mode === "bridge"
                        ? "Local bridge"
                        : "Cloud webhook"
                    : "Sign-in and runner"}
                </strong>
                <span>
                  {coordinator
                    ? "Coordinate only · " +
                      destinations.join(" and ") +
                      " agents"
                    : plans[kind].operations
                        .map((op) => workLabels[op])
                        .join(" · ")}
                </span>
              </CheckRow>
              {plans[kind].scopes.map((scope) => (
                <div className="agent-label" key={scope.projectId}>
                  {data.projects.find((p) => p.id === scope.projectId)?.name}
                  {!coordinator && (
                    <span>
                      {homeRelativePath(
                        selectedFolder(projects, scope)?.path ?? "",
                      )}
                    </span>
                  )}
                </div>
              ))}
            </div>
          ))}
          {coordinator ? (
            <Notice>
              Only a matching reply verifies pickup. A scheduled check may take
              five minutes per project.
            </Notice>
          ) : (
            <Notice>
              Allow these operations for future assignments until paused or
              disconnected. Cloud work sends the task and exact revision to the
              provider. Keep this Mac online.
            </Notice>
          )}
          {test.error && <p role="alert">{test.error}</p>}
          {test.failed && (
            <p role="alert">
              Pickup was not confirmed. Check the trigger in the routine and
              retry.
            </p>
          )}
          {!valid && !test.started && (
            <p role="alert">Access changed. Go back and check permissions.</p>
          )}
          {test.started && !coordinator && !valid && (
            <p role="alert">
              Project access changed. Open Manage connection to check the saved
              folders.
            </p>
          )}
          {test.error && test.started && (
            <p>
              Any successful connections remain in My Agents. Retry to continue
              or manage each connection separately.
            </p>
          )}
          <Foot
            back={
              test.canEdit
                ? () => {
                    test.reset();
                    back();
                  }
                : undefined
            }
            label={
              pending
                ? "Refresh status"
                : test.running
                  ? "Checking…"
                  : test.error || test.failed
                    ? "Retry"
                    : test.passed
                      ? coordinator
                        ? "Done"
                        : "Save connection"
                      : "Run test"
            }
            disabled={
              test.running ||
              (!valid && !coordinator) ||
              (!valid && !test.started)
            }
            next={() => {
              if (pending) void directory.refresh();
              else if (test.passed) void test.finish();
              else void test.test();
            }}
          >
            {test.started && (
              <Button
                variant="tertiary"
                disabled={test.running}
                onClick={finish}
              >
                Manage connection
              </Button>
            )}
          </Foot>
        </>
      );
    }
    if (coordinator) {
      if (step === 0)
        return (
          <>
            <div>
              <h4>Connect once, then delegate</h4>
              <p>
                Grokbot coordinates in the cloud. Wake it directly or through
                this Mac. Choose any available worker.
              </p>
            </div>
            {data.agentSetupPrompt ? (
              <div className="agent-inset">
                <div className="agent-row">
                  <span className="agent-label">Setup prompt</span>
                  <Instructions
                    value={data.agentSetupPrompt}
                    label="Copy prompt"
                  />
                </div>
                <div className="agent-prompt">{data.agentSetupPrompt}</div>
              </div>
            ) : (
              <p role="alert">
                Setup instructions unavailable. Refresh My Agents to retry.
              </p>
            )}
            <Notice>
              Grokbot can delegate to local or cloud agents. It can’t do the
              work itself.
            </Notice>
            <Foot
              label="Continue in Thencee"
              disabled={!data.agentSetupPrompt}
              next={next}
            >
              <p>Paste once in your Grokbot chat</p>
              {data.agentSetupPrompt &&
                data.agentSetupPrompt.length <= 1000 && (
                  <Button
                    onClick={() => {
                      setPreviewError(false);
                      void inboxRequest(
                        directory.account,
                        "previewCoordinator",
                        {
                          prompt: data.agentSetupPrompt,
                        },
                      ).catch(() => setPreviewError(true));
                    }}
                  >
                    Preview in Grokbot
                  </Button>
                )}
            </Foot>
            {previewError && (
              <p role="alert">
                Couldn’t open Grokbot. Copy the prompt and paste it into your
                bot’s chat.
              </p>
            )}
          </>
        );
      if (step === 1)
        return (
          <>
            <div>
              <h4>Allow Grokbot to coordinate</h4>
              <p>Each worker also needs its own project access.</p>
            </div>
            <Connector
              routine={false}
              data={data}
              id={plans.cloud.connectionId}
              choose={(connectionId) => {
                update("cloud", { connectionId, scopes: [] });
                confirm(false);
              }}
            />
            <Button
              disabled={directory.loading}
              onClick={() => void directory.refresh()}
            >
              Refresh connections
            </Button>
            {connector && access("cloud")}
            <p>Delegate to</p>
            {data.inboxRegistrationVersion === 1 &&
              data.mcpWorkerSetupPrompt &&
              targets.includes("cloud") && (
                <div className="agent-inset">
                  <p>
                    For Inbox tasks without a paired Mac, paste this prompt into
                    your cloud agent. Approve its MCP connection, then refresh
                    My Agents.
                  </p>
                  <Instructions
                    value={data.mcpWorkerSetupPrompt}
                    label="Copy worker prompt"
                  />
                </div>
              )}
            <div className="agent-dual">
              {(["local", "cloud"] as Kind[]).map((k) => (
                <Pick
                  key={k}
                  text={k === "local" ? "Local agents" : "Cloud agents"}
                  detail={
                    k === "local" ? "On approved Macs" : "Remote workspaces"
                  }
                  checked={destinations.includes(k)}
                  change={() => dest(toggle(destinations, k))}
                >
                  <Icon icon={k === "local" ? LaptopIcon : CloudIcon} />
                </Pick>
              ))}
            </div>
            <Notice>
              Coordinate only. Read requests, assign work and relay questions.
              No code, tests, review or approvals.
            </Notice>
            <Pick
              text="I limited this routine to Thencee coordination tools."
              detail="Disable unrelated tools and connectors in Grokbot first."
              checked={isolate}
              change={() => confirm(!isolate)}
            />
            <Foot
              back={back}
              label="Allow access"
              disabled={!valid}
              next={next}
            />
          </>
        );
      return (
        <AgentTrigger
          trigger={trigger}
          change={changeTrigger}
          bridgeEnabled={data.bridgeVersion === 1}
          back={back}
          next={next}
        />
      );
    }
    if (step === 0)
      return (
        <>
          <div>
            <h4>Where should {name} work?</h4>
            <p>
              Choose one or both. Each environment gets its own connection and
              project permissions.
            </p>
          </div>
          <div className="agent-dual">
            {targets.map((kind) => (
              <Pick
                key={kind}
                text={environment(kind)}
                detail={
                  kind === "local"
                    ? "Installed CLI"
                    : provider === "codex"
                      ? "Signed-in runner"
                      : "Cloud routine"
                }
                checked={selected.includes(kind)}
                change={() => select(toggle(selected, kind))}
              >
                <EnvironmentIcon kind={kind} />
              </Pick>
            ))}
          </div>
          {selected.map((kind) => (
            <div key={kind} className="agent-note">
              <EnvironmentIcon kind={kind} />
              <span>
                {kind === "local"
                  ? "Use your installed CLI and approved project folders. Quitting Thencee stops local pickup."
                  : "This runner handles private requests through a signed-in Mac."}
              </span>
            </div>
          ))}
          <Foot label="Continue" disabled={!selected.length} next={next} />
        </>
      );
    if (step === 1 && link)
      return (
        <AgentLink
          key={link}
          directory={directory}
          data={data}
          provider={provider}
          kind={link}
          plan={plans[link]}
          back={() => open(undefined)}
          save={(value) => {
            update(link, value);
            open(undefined);
          }}
        />
      );
    if (step === 1)
      return (
        <>
          <div>
            <h4>Link your environments</h4>
            <p>
              Your provider sign-in stays on the device or service where you
              authorize it.
            </p>
          </div>
          {selected.map((kind) => (
            <div className="agent-inset" key={kind}>
              <div className="agent-row">
                <EnvironmentIcon kind={kind} />
                <div className="agent-label">
                  <strong>{environment(kind)}</strong>
                  <span>
                    {kind === "local"
                      ? name + " CLI"
                      : provider === "codex"
                        ? "Via this Mac"
                        : "Cloud routine · Dedicated connector"}
                  </span>
                </div>
                {plans[kind].probe && (
                  <span className="agent-state agent-ok">Linked</span>
                )}
                <Button onClick={() => open(kind)}>
                  {plans[kind].probe
                    ? "View"
                    : kind === "local"
                      ? "Authorize"
                      : provider === "codex"
                        ? "Choose runner"
                        : "Set up routine"}
                </Button>
              </div>
            </div>
          ))}
          <Notice>Connecting never grants access to every project.</Notice>
          <Foot
            back={back}
            label="Choose access"
            disabled={!selected.every((kind) => plans[kind].probe)}
            next={next}
          />
        </>
      );
    return (
      <>
        <div>
          <h4>Choose project access</h4>
          <p>
            Choose the work each connection can accept. Pick an operation per
            request in Inbox.
          </p>
        </div>
        <div className="agent-dual">{selected.map(access)}</div>
        <Notice>
          Merge, publish and deployment permissions stay off. Cloud access uses
          the selected checkout to verify the exact revision.
        </Notice>
        <Foot
          back={back}
          label="Review and test"
          disabled={!valid}
          next={next}
        />
      </>
    );
  }
  return (
    <>
      <div className="agent-row">
        <h3>
          {!test.saved && "Connect "}
          {name}
        </h3>
        {!test.saved && (existing || step > 0) ? (
          <Button
            variant="tertiary"
            disabled={test.running}
            onClick={() => close(agentId)}
          >
            {test.started ? "Close" : "Cancel"}
          </Button>
        ) : (
          coordinator && <Badge variant="quiet">Cloud coordinator</Badge>
        )}
      </div>
      {!test.saved && !link && <Steps coordinator={coordinator} step={step} />}
      <section className="agent-card" aria-live="polite">
        {content()}
      </section>
    </>
  );
}
