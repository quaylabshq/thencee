import { useState } from "react";
import { createRequestId } from "../../lib/request-id.js";
import { Button } from "../ui/button.js";
import { Modal } from "../ui/modal.js";
import { TextField } from "../ui/text-field.js";
import {
  availableInboxGrants,
  useAgentChange,
  type Agent,
  type Command,
  type Directory,
  type Environment,
  type Grant,
  type Registry,
} from "./agent-registry.js";
import { Choice, Instructions, SetupPrompt } from "./agent-setup.js";
import {
  Disclosure,
  Foot,
  Pick,
  environmentTitle,
} from "./agent-setup-parts.js";

type Submit = (command: Command) => Promise<unknown>;
type Connection = NonNullable<Registry["cloudConnections"]>[number];
type Worker = { data: Registry; provider: Agent["provider"]; submit: Submit };
type Link = {
  agentId: string;
  name: string;
  connection: Connection;
  providerEnvironment: string;
  environmentId: string;
  back: () => void;
};

function cloudSetupId(codex: boolean, input: string) {
  const value = input.trim();
  if (codex) return value;
  return (
    /^https:\/\/api\.anthropic\.com\/v1\/claude_code\/routines\/(trig_[A-Za-z0-9_-]+)\/fire$/.exec(
      value,
    )?.[1] ?? value
  );
}

function environmentLabel(data: Registry, link: Link) {
  const names = new Set(
    data.agents
      .find((a) => a.id === link.agentId)
      ?.environments.map((e) => e.name.toLowerCase()),
  );
  for (let index = 1; index <= names.size + 1; index++) {
    const suffix = index === 1 ? "" : " " + index;
    const value =
      link.connection.name
        .trim()
        .slice(0, 77 - link.name.length - suffix.length)
        .trim() + suffix;
    if (!names.has(value.toLowerCase())) return value;
  }
}

export function CloudSetup({
  provider,
  name,
  directory,
  data,
  agentId,
  back,
  close,
  returnFocus,
}: {
  provider: "codex" | "claude";
  name: string;
  directory: Directory;
  data: Registry;
  agentId: string;
  back: () => void;
  close: (id?: string) => void;
  returnFocus: (event: Event) => void;
}) {
  const [environmentId] = useState(createRequestId);
  const [selectedConnection, choose] = useState<string>();
  const [providerEnvironment, setId] = useState("");
  const [access, showAccess] = useState(false);
  const { submit, busy, error, clear } = useAgentChange(directory);
  const codex = provider === "codex";
  const options =
    data.cloudConnections?.filter(
      (c) =>
        c.provider === provider &&
        c.inboxOperations?.includes("task") &&
        c.projectIds.length,
    ) ?? [];
  const connectionId =
    selectedConnection ?? (options.length === 1 ? options[0].id : "");
  const connection = options.find((c) => c.id === connectionId);
  const valid =
    providerEnvironment.length <= 256 &&
    !providerEnvironment.startsWith("sk-") &&
    (codex
      ? /^[a-zA-Z0-9_-]+(?:~[a-zA-Z0-9_-]+)?$/
      : /^trig_[a-zA-Z0-9_-]+$/
    ).test(providerEnvironment);
  const env = data.agents
    .find((a) => a.id === agentId)
    ?.environments.find((e) => e.id === environmentId && e.hosted);
  const step = env ? 3 : access && connection ? 2 : 1;
  const goBack = () => {
    clear();
    showAccess(false);
  };
  const supported = data.cloudVersion === 1 && data.cloudInboxVersion === 1;
  const done = () => close(env ? agentId : undefined);
  return (
    <Modal
      className="agent-dialog"
      title={
        env
          ? "Verify connection"
          : step === 2
            ? "Project access"
            : "Connect " + environmentTitle(provider, "cloud")
      }
      headingMeta={step + " of 3"}
      closeDisabled={busy}
      onClose={done}
      onCloseAutoFocus={returnFocus}
      error={error}
    >
      <fieldset className="agent-form" disabled={busy}>
        {env ? (
          <>
            <CloudVerification
              {...{ env, data, directory, provider, submit }}
            />
            <Foot label="Done" next={done} />
          </>
        ) : !supported ? (
          <>
            <p role="alert">
              Direct cloud setup is unavailable on this server.
            </p>
            <Foot
              back={back}
              label="Refresh"
              next={() => void directory.refresh()}
            />
          </>
        ) : step === 2 && connection ? (
          <CloudGrant
            {...{ provider, data, submit }}
            link={{
              connection,
              agentId,
              name,
              providerEnvironment,
              environmentId,
              back: goBack,
            }}
          />
        ) : (
          <>
            <div>
              <h4>Connect via MCP</h4>
              <p>
                {codex
                  ? "Use a cloud environment with native MCP Events."
                  : "Use a dedicated routine with an API trigger."}
              </p>
            </div>
            <Choice
              label="Thencee connection"
              value={connection?.id ?? ""}
              onChange={(id) => {
                goBack();
                choose(id);
              }}
            >
              <option value="">
                {options.length ? "Select a connection" : "None available"}
              </option>
              {options.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Choice>
            <TextField
              label={codex ? "Environment ID" : "Routine ID"}
              value={providerEnvironment}
              autoComplete="off"
              spellCheck={false}
              placeholder={codex ? "Enter environment ID" : "trig_…"}
              onChange={(event) =>
                setId(cloudSetupId(codex, event.target.value))
              }
            />
            {providerEnvironment && !valid && (
              <p role="alert">
                {codex
                  ? "Enter the full environment ID."
                  : "Paste the API trigger URL or its trig_ ID."}
              </p>
            )}
            <Disclosure
              title="Connection instructions"
              initiallyOpen={!options.length}
            >
              <p>
                Add Thencee as a dedicated MCP connection in{" "}
                {codex ? "the cloud chat" : "the routine"}.
              </p>
              {data.routineConnectorUrl && (
                <>
                  <p>{data.routineConnectorUrl}</p>
                  <Instructions
                    value={data.routineConnectorUrl}
                    label="Copy connector URL"
                  />
                </>
              )}
              <p>
                Turn on “Inbox only”, choose your project and allow access. Then
                refresh here.
              </p>
              <p>
                If the switch is missing, turn off “Only me items” and keep only
                “Inbox messages” and “Send messages and manage handoffs”.
              </p>
              <p>
                {codex
                  ? "Use the full environment ID, including both parts if it contains ~. The host must support signed MCP event subscriptions."
                  : "Paste the API trigger URL or its trig_ ID. Save the trigger token for the next step."}
              </p>
              <Button onClick={() => void directory.refresh()}>
                Refresh connections
              </Button>
            </Disclosure>
            <Foot
              back={back}
              label="Choose access"
              disabled={!valid || !connection}
              next={() => {
                choose(connectionId);
                showAccess(true);
              }}
            />
          </>
        )}
      </fieldset>
    </Modal>
  );
}

export function CloudGrant({
  data,
  provider,
  submit,
  link,
  env,
}: Worker &
  ({ link: Link; env?: never } | { env: Environment; link?: never })) {
  const [executorId] = useState(createRequestId);
  const [selectedProject, select] = useState<string>();
  const [repositoryId, choose] = useState("");
  const [token, setToken] = useState("");
  const [confirmed, confirm] = useState(false);
  const trigger = link && provider === "claude";
  const projects = data.projects.filter(
    (p) =>
      (env ?? link.connection).projectIds?.includes(p.id) &&
      !env?.grants.some((g) => g.projectId === p.id),
  );
  const projectId =
    selectedProject ?? (projects.length === 1 ? projects[0].id : "");
  const repositories =
    data.cloudRepositories?.filter(
      (r) => r.projectId === projectId && r.repository,
    ) ?? [];
  const repository = repositories.find(
    (r) => r.repositoryId === repositoryId,
  )?.repository;
  const validToken =
    !trigger ||
    (/^sk-ant-oat01-[A-Za-z0-9_+.~/-]+={0,2}$/.test(token) &&
      token.length <= 2048);
  const ready =
    confirmed &&
    validToken &&
    projects.some((p) => p.id === projectId) &&
    (!repositoryId || (repository && data.cloudProofAvailable));
  if (data.cloudInboxVersion !== 1)
    return <p>New cloud connections are unavailable.</p>;
  function save() {
    if (!ready) return;
    const fields = {
      executorId,
      projectId,
      confirmed,
      ...(repository && { repository, repositoryId }),
    };
    if (link)
      void submit({
        action: "connectCloudAgent",
        ...fields,
        environmentId: link.environmentId,
        agentId: link.agentId,
        provider,
        providerEnvironment: link.providerEnvironment,
        name: link.name,
        environmentName: environmentLabel(data, link),
        connectionId: link.connection.id,
        ...(trigger && { key: token }),
      });
    else
      void submit({
        action: "grantCloudAgent",
        environmentId: env.id,
        ...fields,
      });
  }
  return (
    <>
      <Choice
        label="Project"
        value={projects.some((p) => p.id === projectId) ? projectId : ""}
        onChange={(id) => {
          select(id);
          choose("");
          confirm(false);
        }}
      >
        <option value="">Choose a project</option>
        {projects.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </Choice>
      {(!!repositories.length || !!repositoryId) && (
        <Choice
          label="GitHub repository (optional)"
          value={repositoryId}
          onChange={(id) => {
            select(projectId);
            choose(id);
            confirm(false);
          }}
        >
          <option value="">None</option>
          {repositoryId && !repository && (
            <option disabled value={repositoryId}>
              Unavailable
            </option>
          )}
          {repositories.map((r) => (
            <option key={r.repositoryId} value={r.repositoryId}>
              {r.repository}
            </option>
          ))}
        </Choice>
      )}
      {repositoryId && (!repository || !data.cloudProofAvailable) && (
        <p role="alert">
          Repository access is unavailable. Refresh or choose None.
        </p>
      )}
      {trigger && (
        <TextField
          label="Routine trigger token"
          type="password"
          autoComplete="new-password"
          value={token}
          onChange={(e) => setToken(e.target.value.trim())}
          hint="Use only this routine’s dedicated trigger token."
        />
      )}
      {trigger && token && !validToken && (
        <p role="alert">Check the routine trigger token.</p>
      )}
      <Pick
        text="Allow Inbox tasks, including edits, within this worker’s permissions."
        disabled={!projects.some((p) => p.id === projectId)}
        checked={confirmed}
        change={() => {
          select(projectId);
          confirm(!confirmed);
        }}
      />
      <Foot
        back={link?.back}
        label={link ? "Connect" : "Add project"}
        disabled={!ready}
        next={save}
      />
    </>
  );
}

export function ResetSubscription({
  env,
  submit,
}: {
  env: Environment;
  submit: Submit;
}) {
  const [confirm, check] = useState(false);
  if (!env.subscribed && !env.subscriptionExpiresAt) return null;
  return (
    <Disclosure title="Replace subscription">
      <Pick
        text="Remove the current subscription"
        checked={confirm}
        change={() => check(!confirm)}
      />
      <Button
        disabled={!confirm}
        onClick={() =>
          void submit({
            action: "resetCloudSubscription",
            environmentId: env.id,
          })
        }
      >
        Reset subscription
      </Button>
    </Disclosure>
  );
}

function delegationHint(data: Registry, projectId: string) {
  const coordinators = data.agents.flatMap((agent) =>
    agent.environments.filter((env) => env.role === "coordinator"),
  );
  if (!coordinators.length)
    return "Connect an orchestrator for this project and choose Cloud agents.";
  const scopes = coordinators.flatMap((env) =>
    env.grants.filter((grant) => grant.projectId === projectId),
  );
  if (!scopes.length)
    return "In your orchestrator’s Access settings, add this project and choose Cloud agents.";
  if (!scopes.some((scope) => scope.destinations?.includes("cloud")))
    return "Connect an orchestrator with Cloud agents enabled for this project.";
  if (
    !scopes.some(
      (scope) => scope.destinations?.includes("cloud") && scope.inboxDelegation,
    )
  )
    return "Turn on Delegate Inbox tasks for this project in your orchestrator’s Access settings.";
  if (
    !availableInboxGrants(data).some(
      ({ env, grant }) =>
        env.role === "coordinator" &&
        grant.projectId === projectId &&
        grant.inboxDelegation &&
        grant.destinations?.includes("cloud"),
    )
  )
    return "Check your orchestrator’s project access and pickup status.";
}

function VerifyGrant({
  grant,
  env,
  submit,
  data,
  ready,
}: {
  grant: Grant;
  env: Environment;
  submit: Submit;
  data: Registry;
  ready: boolean;
}) {
  const [stopped, confirm] = useState(false);
  const expired = grant.checkStatus === "expired";
  const project = data.projects.find((p) => p.id === grant.projectId);
  const direct =
    grant.allowInboxWork &&
    grant.operations.some((op) => String(op) === "task");
  const hint =
    grant.status === "verified" &&
    grant.allowInboxWork &&
    delegationHint(data, grant.projectId);
  const checkable =
    direct &&
    grant.status === "pending" &&
    !grant.testPending &&
    (!grant.checkStatus ||
      ["expired", "cancelled", "rejected"].includes(grant.checkStatus));
  return (
    <div className="agent-fields">
      <strong>{project?.name ?? "Unavailable project"}</strong>
      {grant.error && <p role="alert">{grant.error}</p>}
      {grant.status === "verified" ? (
        <p>
          {grant.allowInboxWork
            ? "Inbox access verified."
            : "Private requests only"}
          {hint && " " + hint}
        </p>
      ) : grant.status === "paused" ? (
        !grant.error && <p>Check project access.</p>
      ) : grant.testPending ? (
        <p role="status">Waiting for the worker to reply.</p>
      ) : grant.repository && !data.cloudProofAvailable ? (
        <p role="alert">Reconnect GitHub to verify this repository.</p>
      ) : !direct ? (
        <p>Use Dashboard to verify this repository grant.</p>
      ) : (
        checkable && (
          <>
            <p>This sends a test task and may use your plan allowance.</p>
            {expired && (
              <Pick
                text="I confirmed the previous run stopped."
                checked={stopped}
                change={() => confirm(!stopped)}
              />
            )}
            <Button
              variant="primary"
              disabled={
                !ready ||
                !project ||
                !grant.approvalRevision ||
                !env.projectIds?.includes(grant.projectId) ||
                !!(expired && (!stopped || !grant.checkId))
              }
              onClick={() =>
                void submit({
                  action: "testCloudAgent",
                  environmentId: env.id,
                  executorId: grant.id,
                  approvalRevision: grant.approvalRevision,
                  ...(expired && { reconciledCheckId: grant.checkId }),
                })
              }
            >
              Verify Inbox access
            </Button>
          </>
        )
      )}
    </div>
  );
}

export function CloudVerification({
  env,
  data,
  provider,
  submit,
  directory,
  grant,
}: Worker & { env: Environment; directory: Directory; grant?: Grant }) {
  const codex = provider === "codex";
  const ready = !!env.subscribed && (!codex || env.wakeStatus === "received");
  const pending = env.wakeStatus === "pending";
  return (
    <>
      <div>
        <strong>{env.name}</strong>
        <p>{env.providerEnvironment}</p>
      </div>
      {env.status === "paused" ? (
        <p>Resume the connection before testing.</p>
      ) : (
        <>
          <p>
            {codex
              ? "Paste the setup prompt into the connected cloud chat."
              : "Save the setup prompt in your connected routine."}
          </p>
          <SetupPrompt value={env.setupPrompt} />
          {codex && !env.subscribed && (
            <p role="status">Waiting for a signed MCP Events subscription.</p>
          )}
          {codex && env.subscribed && !ready && (
            <>
              {pending ? (
                <p role="status">Waiting for wake confirmation.</p>
              ) : (
                <>
                  {env.wakeStatus && (
                    <p role="alert">
                      Wake delivery failed. Check the subscription and retry.
                    </p>
                  )}
                  <Button
                    onClick={() =>
                      void submit({
                        action: "probeCloudAgent",
                        environmentId: env.id,
                      })
                    }
                  >
                    Test wake
                  </Button>
                </>
              )}
            </>
          )}
          {!codex && !env.subscribed && (
            <p role="alert">Reconnect the routine’s API trigger.</p>
          )}
          {(grant ? [grant] : env.grants).map((row) => (
            <VerifyGrant
              key={[row.id, row.approvalRevision, row.checkId].join("/")}
              grant={row}
              {...{ env, submit, data, ready }}
            />
          ))}
        </>
      )}
      <Button
        disabled={directory.loading}
        onClick={() => void directory.refresh()}
      >
        Refresh status
      </Button>
    </>
  );
}
