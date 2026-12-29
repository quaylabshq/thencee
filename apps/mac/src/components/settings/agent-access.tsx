import { useState } from "react";
import type { Project } from "../../types.js";
import { operations } from "../platform/agent-operations.js";
import { Button } from "../ui/button.js";
import { Modal } from "../ui/modal.js";
import { TextField } from "../ui/text-field.js";
import { AgentGrant } from "./agent-grant.js";
import {
  useAgentChange,
  agentProviders,
  type Agent,
  type Directory,
  type Environment,
  type Grant,
  type Registry,
  type Command,
} from "./agent-registry.js";
import { Connector, Instructions, TriggerSecret } from "./agent-setup.js";

const titles = {
  manage: "Manage environment",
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
  const [panel, setPanel] = useState(initial),
    [grantId, select] = useState("");
  const [url, setUrl] = useState(""),
    [secret, setSecret] = useState(""),
    [connection, choose] = useState("");
  const { submit, busy, error, clear } = useAgentChange(directory);
  const local = data.localEnvironments.find((item) => item.id === env.id);
  const coordinator = env.role === "coordinator",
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
  const canGrant = coordinator || env.status === "verified";
  const available = data.projects.some(
    (p) => !env.grants.some((g) => g.projectId === p.id),
  );
  function go(next: Panel, g?: Grant) {
    clear();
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
  const title = titles[panel];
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
          {panel === "manage" && (
            <>
              <strong>
                {agentProviders[agent.provider]} ·{" "}
                {env.kind === "cloud" ? "Cloud" : "Local"}
              </strong>
              <p>
                {coordinator
                  ? "This coordinator delegates all technical work."
                  : local
                    ? "Keep Thencee running on this Mac. Quitting or going offline stops pickup."
                    : "Use the original Mac to approve folders or reauthorize this environment."}
              </p>
              {local?.cloudEnvironment && <p>{local.cloudEnvironment}</p>}
              {env.lastVerifiedAt && (
                <p>
                  Last connection check ·{" "}
                  {new Date(env.lastVerifiedAt).toLocaleString()}
                </p>
              )}
              {env.kind === "cloud" && !coordinator && (
                <p>
                  A connection check verifies the runner. Only an assignment
                  with evidence confirms cloud execution.
                </p>
              )}
              <Instructions
                value={env.prompt}
                label="Copy routine instructions"
              />
              <Button onClick={() => go("access")}>Manage access</Button>
              <Button onClick={() => go("revoke")}>Revoke environment</Button>
            </>
          )}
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
                    {item.status === "verified"
                      ? coordinator || item.online
                        ? "Available"
                        : "Offline"
                      : item.status === "pending"
                        ? coordinator
                          ? "Needs test"
                          : "Needs approval"
                        : item.status === "paused"
                          ? "Paused"
                          : "Needs attention"}{" "}
                    ·{" "}
                    {coordinator
                      ? "Coordination"
                      : item.operations.map((op) => operations[op]).join(", ")}
                  </p>
                  {item.error && <p>{item.error}</p>}
                  <div className="agent-row">
                    {!paused && (
                      <>
                        {item.status === "pending" && local && canGrant && (
                          <Button onClick={() => go("approve", item)}>
                            Approve folder
                          </Button>
                        )}
                        {coordinator && item.status !== "paused" && (
                          <Button
                            disabled={env.testPending}
                            onClick={() => go("test", item)}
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
                    {coordinator && env.grants.length > 0 && (
                      <>
                        <p>
                          Paste these instructions into your agent, then test
                          pickup.
                        </p>
                        <Instructions
                          value={env.prompt}
                          label="Copy routine instructions"
                        />
                      </>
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
              local={!!local}
              grant={grant}
              submit={(cmd) => void save(cmd, "access")}
            />
          )}
          {panel === "test" &&
            (coordinator ? (
              <>
                <p>
                  Configure the routine first. Thencee sends a harmless
                  challenge and waits for a matching reply.{" "}
                  {env.mode === "scheduled"
                    ? "Pickup may take five minutes."
                    : "Webhook delivery alone cannot verify pickup."}
                </p>
                <Instructions
                  value={env.prompt}
                  label="Copy routine instructions"
                />
                {env.mode === "webhook" && (
                  <>
                    <TextField
                      label="Webhook URL"
                      type="password"
                      autoComplete="off"
                      hint={
                        env.hasWebhook
                          ? "Leave both fields blank to use the saved webhook."
                          : "Copy the HTTPS trigger URL from the routine."
                      }
                      value={url}
                      onChange={(e) => setUrl(e.target.value)}
                    />
                    <TextField
                      label="Webhook key"
                      type="password"
                      autoComplete="off"
                      value={secret}
                      onChange={(e) => setSecret(e.target.value)}
                    />
                  </>
                )}
                <Button
                  variant="primary"
                  disabled={
                    env.testPending ||
                    (env.mode === "webhook" &&
                      !((url && secret) || (!url && !secret && env.hasWebhook)))
                  }
                  onClick={() =>
                    void save({
                      action: "testAgent",
                      ...target,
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
              {!grant && (coordinator || routine) && (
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
                  ? "Block active assignments and stop pickup until you reauthorize."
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
                {title}
              </Button>
            </>
          )}
        </fieldset>
      )}
    </Modal>
  );
}
