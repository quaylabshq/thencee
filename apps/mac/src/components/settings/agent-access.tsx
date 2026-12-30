import { useState } from "react";
import type { Project } from "../../types.js";
import { operations } from "../platform/agent-operations.js";
import { Button } from "../ui/button.js";
import { Modal } from "../ui/modal.js";

import { AgentGrant } from "./agent-grant.js";
import {
  useAgentChange,
  type Agent,
  type Directory,
  type Environment,
  type Grant,
  type Registry,
  type Command,
} from "./agent-registry.js";
import { TriggerFields } from "./agent-trigger.js";
import { Choice, Connector, TriggerSecret } from "./agent-setup.js";

const titles = {
  test: "Test connection",
  pause: "Pause access",
  reconnect: "Reauthorize",
  revoke: "Revoke access",
  access: "Manage access",
  add: "Add project",
  approve: "Approve folder",
};
export type Panel = keyof typeof titles;

export function AgentAccess({
  initial,
  agent,
  directory,
  data,
  env,
  projects,
  close,
}: {
  initial: Panel;
  agent: Agent;
  directory: Directory;
  data: Registry;
  env: Environment;
  projects: Project[];
  close: () => void;
}) {
  const [turnOff, setTurnOff] = useState<string>();
  const [mode, setMode] = useState(env.mode);
  const [panel, setPanel] = useState(initial),
    [grantId, select] = useState("");
  const [url, setUrl] = useState(""),
    [secret, setSecret] = useState(""),
    [connection, choose] = useState("");
  const { submit, busy, error, clear } = useAgentChange(directory);
  const local = data.localEnvironments.find((item) => item.id === env.id);
  const coordinator = env.role === "coordinator",
    mcp = agent.provider === "mcp",
    routine = agent.provider === "claude" && env.kind === "cloud";
  const grant = env.grants.find((g) => g.id === grantId);
  const target = {
    environmentId: env.id,
    ...(grantId && { executorId: grantId }),
  };
  const paused = env.status === "paused";
  const projectName = (g: Grant) =>
    data.projects.find((p) => p.id === g.projectId)?.name ??
    "Unavailable project";
  const canGrant = mcp || coordinator || env.status === "verified";
  const available = data.projects.some(
    (p) =>
      (!mcp || env.projectIds?.includes(p.id)) &&
      !env.grants.some((g) => g.projectId === p.id),
  );
  function go(next: Panel, g?: Grant) {
    clear();
    setTurnOff(undefined);
    setSecret("");
    setUrl("");
    choose("");
    setPanel(next);
    select(g?.id ?? "");
  }
  async function save(cmd: Command, next?: Panel) {
    if (!(await submit(cmd))) return;
    if (next) go(next);
    else close();
  }
  const title =
    panel === "revoke" && !grant
      ? "Disconnect " + env.name + "?"
      : titles[panel];
  const stored = env.mode === "bridge" ? local?.hasWebhook : env.hasWebhook;
  const webhook = env.mode === "bridge" || env.mode === "webhook";
  return (
    <Modal
      title={title}
      heading={title}
      description={
        agent.name +
        " · " +
        env.name +
        (grant ? " · " + projectName(grant) : "")
      }
      closeDisabled={busy}
      onClose={close}
      error={error}
    >
      {grantId && !grant ? (
        <p>This project changed. Reopen the environment to check its access.</p>
      ) : (
        <fieldset
          className="agent-form"
          disabled={busy}
          onChange={() => clear()}
        >
          {panel === "access" && (
            <>
              {!env.grants.length && (
                <p>
                  No project access yet. Approve only the projects this
                  environment needs.
                </p>
              )}
              {env.grants.map((item) => (
                <div className="agent-card" key={item.id}>
                  <strong>{projectName(item)}</strong>
                  <p>
                    {mcp &&
                    item.status === "verified" &&
                    (env.status !== "verified" ||
                      (coordinator && !item.inboxDelegation))
                      ? "Messaging only"
                      : item.status === "verified"
                        ? (coordinator && env.mode !== "bridge") || item.online
                          ? "Available"
                          : "Offline"
                        : item.status === "pending"
                          ? coordinator || mcp
                            ? "Needs test"
                            : "Needs approval"
                          : item.status === "paused"
                            ? "Paused"
                            : "Needs attention"}{" "}
                    ·{" "}
                    {coordinator
                      ? "Coordinate only · " +
                        (item.destinations ?? []).join(" and ")
                      : mcp
                        ? "Inbox worker"
                        : item.operations
                            .map((op) => operations[op])
                            .join(", ")}
                  </p>
                  {item.error && <p>{item.error}</p>}
                  {coordinator &&
                    data.inboxRegistrationVersion === 1 &&
                    env.status === "verified" &&
                    item.status === "verified" &&
                    item.approvalRevision && (
                      <>
                        <label className="agent-check">
                          <input
                            type="checkbox"
                            checked={!!item.inboxDelegation}
                            disabled={env.testPending}
                            onChange={(event) => {
                              // Keep the same request ID if the receipt is lost.
                              event.stopPropagation();
                              if (event.target.checked)
                                void submit({
                                  action: "setInboxDelegation",
                                  environmentId: env.id,
                                  executorId: item.id,
                                  approvalRevision: item.approvalRevision,
                                  inboxDelegation: true,
                                });
                              else setTurnOff(item.id);
                            }}
                          />
                          Delegate Inbox tasks
                        </label>
                        {turnOff === item.id && item.inboxDelegation && (
                          <>
                            <p role="alert">
                              Turning this off cancels active tasks for this
                              project. Messages stay assigned.
                            </p>
                            <div className="agent-row">
                              <Button onClick={() => setTurnOff(undefined)}>
                                Keep on
                              </Button>
                              <Button
                                onClick={() =>
                                  void save(
                                    {
                                      action: "setInboxDelegation",
                                      environmentId: env.id,
                                      executorId: item.id,
                                      approvalRevision: item.approvalRevision,
                                      inboxDelegation: false,
                                    },
                                    "access",
                                  )
                                }
                              >
                                Turn off
                              </Button>
                            </div>
                          </>
                        )}
                      </>
                    )}
                  <div className="agent-row">
                    {!paused && (
                      <>
                        {item.status === "pending" &&
                          !coordinator &&
                          local &&
                          canGrant && (
                            <Button onClick={() => go("approve", item)}>
                              Approve folder
                            </Button>
                          )}
                        {(coordinator || mcp) && item.status !== "paused" && (
                          <Button
                            disabled={env.testPending}
                            onClick={() =>
                              go("test", mcp && !coordinator ? item : undefined)
                            }
                          >
                            Test
                          </Button>
                        )}
                        {item.status === "paused" ? (
                          <Button onClick={() => go("reconnect", item)}>
                            Reauthorize
                          </Button>
                        ) : (
                          <Button onClick={() => go("pause", item)}>
                            Pause
                          </Button>
                        )}
                      </>
                    )}
                    <Button onClick={() => go("revoke", item)}>Revoke</Button>
                  </div>
                </div>
              ))}
              {!paused &&
                (canGrant ? (
                  <>
                    {available && (
                      <Button onClick={() => go("add")}>Add project</Button>
                    )}
                  </>
                ) : (
                  <>
                    <p>
                      Test sign-in on the paired Mac before granting access.
                    </p>
                    <Button onClick={() => go("test")}>Test</Button>
                  </>
                ))}
            </>
          )}
          {(panel === "add" || panel === "approve") && (
            <AgentGrant
              data={data}
              env={env}
              projects={projects}
              local={!!local && !coordinator}
              mcp={mcp}
              grant={grant}
              submit={(cmd) => void save(cmd, "access")}
            />
          )}
          {panel === "test" &&
            (mcp && !coordinator ? (
              <>
                <p>
                  Thencee sends a test task through MCP. After your worker
                  replies, refresh its status.
                </p>
                <Button
                  variant="primary"
                  disabled={env.testPending}
                  onClick={() => void save({ action: "testAgent", ...target })}
                >
                  Test pickup
                </Button>
              </>
            ) : coordinator ? (
              <>
                <p>
                  Configure the routine first. Thencee sends a harmless
                  challenge and waits for a matching reply.{" "}
                  {env.mode === "scheduled"
                    ? "Pickup may take five minutes."
                    : "Webhook delivery alone cannot verify pickup."}
                </p>

                {webhook && (
                  <TriggerFields
                    url={url}
                    secret={secret}
                    setUrl={setUrl}
                    setSecret={setSecret}
                    stored={stored}
                  />
                )}
                {env.mode === "bridge" && (
                  <p>Use the paired Mac. Its trigger stays in Keychain.</p>
                )}
                <Button
                  variant="primary"
                  disabled={
                    env.testPending ||
                    (env.mode === "bridge" && !local) ||
                    (webhook &&
                      !((url && secret) || (!url && !secret && stored)))
                  }
                  onClick={() =>
                    void save({
                      action: "testAgent",
                      environmentId: env.id,
                      mode: env.mode,
                      confirmed: true,
                      ...(url && { url: url.trim(), key: secret.trim() }),
                    })
                  }
                >
                  Test pickup
                </Button>
              </>
            ) : (
              <>
                {!local && (
                  <p>
                    After requesting a check, open My Agents on the paired Mac.
                    Choose Test, then Check runner.
                  </p>
                )}
                <p>
                  Check the installed tool and sign-in on{" "}
                  {local ? "this" : "the paired"} Mac. This does not start a job
                  or confirm remote execution.
                </p>
                <Button
                  variant="primary"
                  disabled={env.testPending && !local}
                  onClick={() =>
                    void save(
                      {
                        action: local ? "verifyAgent" : "testAgent",
                        ...target,
                      },
                      "access",
                    )
                  }
                >
                  {local ? "Check runner" : "Request check"}
                </Button>
              </>
            ))}
          {panel === "reconnect" && (
            <>
              <p>
                Check access again before this environment picks up work.
                Existing approvals cannot expand to new operations.
              </p>
              {!grant && !mcp && coordinator && (
                <Choice
                  label="Trigger"
                  value={mode}
                  onChange={(v) => setMode(v as typeof mode)}
                >
                  <option value="scheduled">Cloud schedule</option>
                  <option value="webhook">Cloud webhook</option>
                  {data.bridgeVersion === 1 && (
                    <option value="bridge">Local bridge</option>
                  )}
                </Choice>
              )}
              {!grant && !mcp && (coordinator || routine) && (
                <>
                  <Connector
                    current={env.connectionId}
                    routine={routine}
                    data={data}
                    id={connection}
                    choose={choose}
                  />
                  <Button onClick={() => void directory.refresh()}>
                    Refresh connections
                  </Button>
                  {routine && (
                    <TriggerSecret value={secret} change={setSecret} />
                  )}
                </>
              )}
              <Button
                variant="primary"
                disabled={!grant && routine && (!connection || !secret.trim())}
                onClick={() =>
                  void save(
                    {
                      action: "reauthorizeAgent",
                      ...target,
                      confirmed: true,
                      ...(!grant && !mcp && coordinator && { mode }),
                      ...(connection && { connectionId: connection }),
                      ...(!grant &&
                        routine && {
                          cloudEnvironment: local?.cloudEnvironment,
                          routineKey: secret.trim(),
                        }),
                    },
                    "access",
                  )
                }
              >
                Reauthorize
              </Button>
            </>
          )}
          {(panel === "pause" || panel === "revoke") && (
            <>
              <p>
                {panel === "pause"
                  ? "Block active assignments and stop pickup. Choose Resume to reconnect or change the trigger."
                  : "Cancel outstanding assignments and remove access. History stays visible. Reconnecting requires new approval."}{" "}
                {grant
                  ? "This affects only this project."
                  : "This affects all projects in this environment."}{" "}
                Check the provider separately for any work already running.
              </p>
              <Button
                variant="primary"
                onClick={() =>
                  void save(
                    {
                      action: panel === "pause" ? "pauseAgent" : "revokeAgent",
                      ...target,
                    },
                    grant ? "access" : undefined,
                  )
                }
              >
                {panel === "revoke" && !grant ? "Disconnect" : title}
              </Button>
            </>
          )}
        </fieldset>
      )}
    </Modal>
  );
}
