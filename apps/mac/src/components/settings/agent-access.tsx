import { useState } from "react";
import type { Project } from "../../types.js";
import { agentPermissions, operations } from "../platform/agent-operations.js";
import { Button } from "../ui/button.js";
import { Modal } from "../ui/modal.js";

import { AgentGrant } from "./agent-grant.js";
import {
  grantAvailability,
  useAgentChange,
  type Agent,
  type Directory,
  type Environment,
  type Grant,
  type Registry,
  type Command,
} from "./agent-registry.js";
import { TriggerFields } from "./agent-trigger.js";
import {
  CloudGrant,
  CloudVerification,
  ResetSubscription,
} from "./agent-cloud-setup.js";
import { Choice, Connector } from "./agent-setup.js";

const titles = {
  test: "Test connection",
  pause: "Pause access",
  reconnect: "Reauthorize",
  revoke: "Revoke access",
  access: "Project access",
  details: "Connection details",
  add: "Add project",
  approve: "Approve folder",
};
export type Panel = keyof typeof titles;

export function AgentAccess({
  initial,
  inbox,
  agent,
  directory,
  data,
  env,
  projects,
  close,
}: {
  initial: Panel;
  inbox?: () => void;
  agent: Agent;
  directory: Directory;
  data: Registry;
  env: Environment;
  projects: Project[];
  close: () => void;
}) {
  const [turnOff, setTurnOff] = useState<string>();
  const [details, expand] = useState<string>();
  const [mode, setMode] = useState(env.mode);
  const [panel, setPanel] = useState(initial),
    [grantId, select] = useState("");
  const [url, setUrl] = useState(""),
    [secret, setSecret] = useState(""),
    [connection, choose] = useState("");
  const { submit, busy, error, clear } = useAgentChange(directory);
  const local = data.localEnvironments.find((item) => item.id === env.id);
  const coordinator = env.role === "coordinator",
    mcp = agent.provider === "mcp";
  const grant = env.grants.find((g) => g.id === grantId);
  const target = {
    environmentId: env.id,
    ...(env.hosted && { hosted: true }),
    ...(grantId && { executorId: grantId }),
  };
  const paused = env.status === "paused";
  const projectName = (g: Grant) =>
    data.projects.find((p) => p.id === g.projectId)?.name ??
    "Unavailable project";
  const canGrant =
    env.hosted || mcp || coordinator || env.status === "verified";
  const available = data.projects.some(
    (p) =>
      (!(mcp || env.hosted) || env.projectIds?.includes(p.id)) &&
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
  const disabling = env.grants.find(
    (item) => item.id === turnOff && item.inboxDelegation,
  );
  const role = coordinator ? "Orchestrator" : "Worker";
  const subject = mcp ? role : env.name;
  return (
    <Modal
      className="agent-dialog"
      title={title}
      heading={title}
      description={
        agent.name + " · " + subject + (grant ? " · " + projectName(grant) : "")
      }
      closeDisabled={busy}
      onClose={() => {
        if (!busy) close();
      }}
      error={disabling ? undefined : error}
    >
      {grantId && !grant ? (
        <p>This project changed. Reopen the environment to check its access.</p>
      ) : (
        <fieldset
          className="agent-form"
          disabled={busy}
          onChange={() => clear()}
        >
          {panel === "details" && (
            <>
              <strong>
                {env.kind === "local" ? "Local" : "Cloud"} ·{" "}
                {mcp ? env.name : role}
              </strong>
              {env.hosted ? (
                <p>Direct MCP · {env.providerEnvironment}</p>
              ) : mcp ? (
                <p>Approve project access and test pickup through MCP.</p>
              ) : coordinator ? (
                <p>
                  {env.mode === "bridge"
                    ? "Local bridge · Keep the paired Mac online."
                    : env.mode === "scheduled"
                      ? "Cloud schedule · Every 5 minutes"
                      : "Cloud webhook"}
                </p>
              ) : (
                <p>
                  Keep {local ? "this" : "the paired"} Mac online. Use the
                  paired account to approve access. Changing computers requires
                  a new connection.
                </p>
              )}
              {env.lastVerifiedAt && (
                <p>
                  Last connection check ·{" "}
                  {new Date(env.lastVerifiedAt).toLocaleString()}
                </p>
              )}
              {inbox && (
                <Button size="sm" onClick={inbox}>
                  Open Inbox
                </Button>
              )}
            </>
          )}
          {panel === "access" && (
            <>
              {!env.grants.length && <p>No project access yet.</p>}
              {env.grants.map((item) => {
                const status = grantAvailability(
                  env,
                  item,
                  mcp,
                  data.inboxRegistrationVersion === 1,
                );
                const scope = coordinator
                  ? "Coordinate only · " +
                    (item.destinations ?? []).join(" and ")
                  : env.hosted
                    ? [
                        item.allowInboxWork
                          ? "Inbox worker"
                          : "Private requests only",
                        item.repository,
                      ]
                        .filter(Boolean)
                        .join(" · ")
                    : mcp
                      ? "Inbox worker"
                      : data.generalWorkVersion === 2
                        ? agentPermissions(
                            item.operations.filter((op) => op !== "task"),
                            2,
                          )
                            .map(({ label }) => label)
                            .join(", ")
                        : item.operations
                            .map((op) =>
                              op === "task" ? "Inbox worker" : operations[op],
                            )
                            .join(", ");
                const visible = details === item.id;
                return (
                  <div className="agent-fields" key={item.id}>
                    <div className="agent-row">
                      <div className="agent-label">
                        <strong>{projectName(item)}</strong>
                        <span>
                          {env.kind === "local" ? "Local" : "Cloud"} · {status}
                        </span>
                      </div>
                      <Button
                        size="sm"
                        aria-expanded={visible}
                        onClick={() => expand(visible ? undefined : item.id)}
                      >
                        Details
                      </Button>
                    </div>
                    {item.error && <p role="alert">{item.error}</p>}
                    {!paused &&
                      item.status === "pending" &&
                      !coordinator &&
                      local &&
                      canGrant && (
                        <Button
                          variant="primary"
                          onClick={() => go("approve", item)}
                        >
                          Approve folder
                        </Button>
                      )}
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
                        </>
                      )}
                    {visible && (
                      <>
                        <p>{scope}</p>
                        <div className="agent-row">
                          {!paused && (
                            <>
                              {(coordinator || mcp || env.hosted) &&
                                item.status !== "paused" && (
                                  <Button
                                    disabled={env.testPending}
                                    onClick={() =>
                                      go(
                                        "test",
                                        (mcp || env.hosted) && !coordinator
                                          ? item
                                          : undefined,
                                      )
                                    }
                                  >
                                    Test
                                  </Button>
                                )}
                              {item.status === "paused" ? (
                                (!env.hosted ||
                                  (item.projectPaused &&
                                    env.projectIds?.includes(
                                      item.projectId,
                                    ))) && (
                                  <Button onClick={() => go("reconnect", item)}>
                                    Reauthorize
                                  </Button>
                                )
                              ) : (
                                <Button onClick={() => go("pause", item)}>
                                  Pause
                                </Button>
                              )}
                            </>
                          )}
                          <Button onClick={() => go("revoke", item)}>
                            Revoke
                          </Button>
                        </div>
                      </>
                    )}
                  </div>
                );
              })}
              {!paused &&
                (canGrant ? (
                  <>
                    {available && (
                      <Button variant="primary" onClick={() => go("add")}>
                        Add project
                      </Button>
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
          {(panel === "add" || panel === "approve") &&
            (env.hosted ? (
              <CloudGrant
                data={data}
                env={env}
                provider={agent.provider}
                submit={(cmd) => save(cmd, "test")}
              />
            ) : (
              <AgentGrant
                data={data}
                env={env}
                projects={projects}
                local={!!local && !coordinator}
                mcp={mcp}
                grant={grant}
                submit={(cmd) => void save(cmd, "access")}
              />
            ))}
          {panel === "test" &&
            (env.hosted ? (
              <CloudVerification
                data={data}
                env={env}
                provider={agent.provider}
                directory={directory}
                submit={submit}
                grant={grant}
              />
            ) : mcp && !coordinator ? (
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
              {!grant && env.hosted && agent.provider === "codex" && (
                <ResetSubscription env={env} submit={submit} />
              )}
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
              {!grant && !mcp && coordinator && (
                <>
                  <Connector
                    current={env.connectionId}
                    data={data}
                    id={connection}
                    choose={choose}
                  />
                  <Button onClick={() => void directory.refresh()}>
                    Refresh connections
                  </Button>
                </>
              )}
              <Button
                variant="primary"
                onClick={() =>
                  void save(
                    {
                      action: "reauthorizeAgent",
                      ...target,
                      confirmed: true,
                      ...(!grant && !mcp && coordinator && { mode }),
                      ...(connection && { connectionId: connection }),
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
                className={panel === "revoke" ? "th-button--danger" : undefined}
                variant={panel === "pause" ? "primary" : "secondary"}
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
      {disabling && (
        <Modal
          className="agent-dialog"
          title="Turn off delegation?"
          closeDisabled={busy}
          onClose={() => {
            if (!busy) setTurnOff(undefined);
          }}
          error={error}
          footer={
            <>
              <Button disabled={busy} onClick={() => setTurnOff(undefined)}>
                Keep on
              </Button>
              <Button
                className="th-button--danger"
                disabled={busy}
                onClick={() =>
                  void save(
                    {
                      action: "setInboxDelegation",
                      environmentId: env.id,
                      executorId: disabling.id,
                      approvalRevision: disabling.approvalRevision,
                      inboxDelegation: false,
                    },
                    "access",
                  )
                }
              >
                Turn off
              </Button>
            </>
          }
        >
          <p>
            This cancels active tasks for {projectName(disabling)}. Messages
            stay assigned.
          </p>
        </Modal>
      )}
    </Modal>
  );
}
