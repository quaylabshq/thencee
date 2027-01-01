import { WorkerApproval, WorkerModel } from "./worker-settings.js";
import { useState } from "react";
import { inboxRequest } from "../platform/inbox-command.js";
import { agentPermissions } from "../platform/agent-operations.js";
import { CircleCheckIcon, CloudIcon, LaptopIcon, PlusIcon } from "lucide-react";
import { createRequestId } from "../../lib/request-id.js";
import type { Project } from "../../types.js";
import { Modal } from "../ui/modal.js";
import { Button } from "../ui/button.js";
import { Icon } from "../ui/icon.js";
import {
  agentProviders,
  availableInboxGrants,
  type Agent,
  type Directory,
  type Kind,
  type Provider,
  type Registry,
} from "./agent-registry.js";
import { Connector, SetupPrompt } from "./agent-setup.js";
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
  Disclosure,
  environmentTitle,
  toggle,
} from "./agent-setup-parts.js";
import { CloudSetup } from "./agent-cloud-setup.js";
import { AgentLink } from "./agent-link.js";
import { AgentTrigger, emptyTrigger } from "./agent-trigger.js";
import { useAgentSetup } from "./use-agent-setup.js";
import { homeRelativePath } from "../projects/project-sources.js";

function setupDestination(data: Registry, plan: Plan, coordinator: boolean) {
  const registration = data.inboxRegistrationVersion === 1;
  if (!registration && !coordinator) return "inbox";
  const available = availableInboxGrants(data);
  const current = available.filter(
    ({ env, grant }) =>
      env.id === plan.environmentId &&
      plan.scopes.some((scope) => scope.executorId === grant.id),
  );
  if (!current.length) return "access";
  const matched = current.some(({ env, grant }) =>
    available.some(
      (other) =>
        other.env.role !== env.role &&
        other.grant.projectId === grant.projectId &&
        (env.role === "coordinator"
          ? grant.destinations?.includes(other.env.kind)
          : other.grant.destinations?.includes(env.kind)),
    ),
  );
  if (matched) return "inbox";
  return coordinator ? "worker" : "orchestrator";
}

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
  returnFocus,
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
  returnFocus: (event: Event) => void;
}) {
  const [previewError, setPreviewError] = useState(false);
  const [agentId] = useState(() => existing?.id ?? createRequestId());
  const [selected, select] = useState<Kind[]>(targets.slice(0, 1)),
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
  const controls = {
    value: plans.local.localSettings,
    change: (patch: Partial<Plan["localSettings"]>) =>
      update("local", {
        localSettings: { ...plans.local.localSettings, ...patch },
      }),
  };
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
  const finish = () => close(agentId);
  function content() {
    if (test.saved) {
      const destination = setupDestination(
        data,
        plans[selected[0]],
        coordinator,
      );
      const notice = {
        access: coordinator
          ? "Open Access and turn on Delegate Inbox tasks for the projects you want to use."
          : "Keep this Mac online and check the worker’s project in Access.",
        orchestrator:
          "In your orchestrator’s Access, allow local agents and turn on Delegate Inbox tasks for the same project.",
        worker: "Connect a worker or check its access to the same project.",
        inbox: coordinator
          ? "Assign a message to your orchestrator in Inbox."
          : "The runner passed its sign-in check. No work has run yet.",
      };
      return (
        <>
          <div className="agent-row">
            <Icon icon={CircleCheckIcon} className="agent-ok" size="lg" />
            <div className="agent-label">
              <strong>{name} connected</strong>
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
                    : agentPermissions(
                        plans[kind].operations,
                        data.generalWorkVersion,
                        workLabels,
                      )
                        .map(({ label }) => label)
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
          <Notice>{notice[destination]}</Notice>
          <div className="agent-tools">
            <Button
              variant={
                destination === "inbox" || destination === "worker"
                  ? "tertiary"
                  : "primary"
              }
              onClick={finish}
            >
              Manage connection
            </Button>
            {destination === "worker" && (
              <Button variant="primary" onClick={addWorker}>
                <Icon icon={PlusIcon} />
                Connect agent
              </Button>
            )}
            {destination === "inbox" && inbox && (
              <Button variant="primary" onClick={inbox}>
                Try in Inbox
              </Button>
            )}
          </div>
        </>
      );
    }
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
                ? "This test grants coordination access and checks pickup for each project. It may use your plan allowance. No worker starts."
                : "This test registers the runners and checks sign-in without starting a job. Saving grants folder access."}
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
                    : agentPermissions(
                        plans[kind].operations,
                        data.generalWorkVersion,
                        workLabels,
                      )
                        .map(({ label }) => label)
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
              Keep this Mac online for local pickup. Pause access at any time.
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
            <p>
              Paste the setup prompt in your Grokbot chat. Grokbot coordinates
              work through your approved agents.
            </p>
            <SetupPrompt value={data.agentSetupPrompt} />
            <Foot
              label="Continue in Thencee"
              disabled={!data.agentSetupPrompt}
              next={next}
            >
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

            {data.inboxRegistrationVersion === 1 &&
              data.mcpWorkerSetupPrompt &&
              targets.includes("cloud") && (
                <Disclosure title="Connect a cloud worker">
                  <p>
                    Paste this into your cloud agent for Inbox tasks without a
                    paired Mac. Approve its MCP connection, then refresh My
                    Agents.
                  </p>
                  <SetupPrompt
                    value={data.mcpWorkerSetupPrompt}
                    label="Copy worker prompt"
                  />
                </Disclosure>
              )}
            <strong>Delegate to</strong>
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
            <p>Each environment has its own connection and project access.</p>
          </div>
          <div className="agent-dual">
            {targets.map((kind) => (
              <Pick
                key={kind}
                text={environment(kind)}
                detail={kind === "local" ? "Installed CLI" : "Direct MCP"}
                radio="worker-location"
                checked={selected.includes(kind)}
                change={() => select([kind])}
              >
                <EnvironmentIcon kind={kind} />
              </Pick>
            ))}
          </div>
          <Foot label="Continue" disabled={!selected.length} next={next} />
        </>
      );
    if (step === 1 && link)
      return (
        <AgentLink
          key={link}
          directory={directory}
          provider={provider}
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
                  <span>{name} CLI</span>
                  {kind === "local" && (
                    <WorkerModel
                      account={directory.account}
                      provider={provider}
                      {...controls}
                    />
                  )}
                </div>
                {plans[kind].probe && (
                  <span className="agent-state agent-ok">Linked</span>
                )}
                <Button onClick={() => open(kind)}>
                  {plans[kind].probe ? "View" : "Authorize"}
                </Button>
              </div>
              {kind === "local" && <WorkerApproval {...controls} />}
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
          <p>Choose the folders and permissions for each environment.</p>
        </div>
        <div className="agent-dual">{selected.map(access)}</div>
        <Notice>
          This does not grant permission to merge, publish or deploy.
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
  if (provider !== "grok" && selected[0] === "cloud" && step > 0)
    return (
      <CloudSetup
        provider={provider}
        name={existing?.name ?? name}
        directory={directory}
        data={data}
        agentId={agentId}
        back={back}
        close={close}
        returnFocus={returnFocus}
      />
    );
  return (
    <Modal
      title={test.saved ? name : "Connect " + name}
      headingMeta={
        !test.saved && !test.approving ? step + 1 + " of 4" : undefined
      }
      className="agent-dialog"
      closeDisabled={test.running}
      onClose={() => {
        if (!test.running) close(test.saved ? agentId : undefined);
      }}
      onCloseAutoFocus={returnFocus}
    >
      <section className="agent-form" aria-live="polite">
        {content()}
      </section>
    </Modal>
  );
}
