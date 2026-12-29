import { useState } from "react";
import { createRequestId } from "../../lib/request-id.js";
import type { Project } from "../../types.js";

import { operations, type Operation } from "../platform/agent-operations.js";
import {
  agentFolders as folders,
  homeRelativePath,
} from "../projects/project-sources.js";
import { Button } from "../ui/button.js";
import { Switch } from "../ui/switch.js";
import type {
  Command,
  Environment,
  Registry,
  Grant,
  Kind,
} from "./agent-registry.js";
import { Choice } from "./agent-setup.js";

export function AgentGrant({
  data,
  env,
  projects,
  local,
  grant,
  submit,
}: {
  data: Registry;
  env: Environment;
  projects: Project[];
  local: boolean;
  grant?: Grant;
  submit: (cmd: Command) => void;
}) {
  const [id] = useState(createRequestId);
  const [project, setProject] = useState(grant?.projectId ?? ""),
    [folder, setFolder] = useState("");
  const [isolated, setIsolated] = useState(grant?.allowWorktree === true);
  const canIsolate =
    local &&
    env.kind === "local" &&
    env.role === "executor" &&
    data.dispatchVersion === 1;
  const [scope, setScope] = useState<Operation[]>(grant?.operations ?? []);
  const [destinations, setDestinations] = useState<Kind[]>(
    grant?.destinations ?? [],
  );
  const coordinator = env.role === "coordinator";
  const connector = (
    coordinator ? data.connections : data.routineConnections
  ).find((c) => c.id === env.connectionId);
  const choices = data.projects.filter(
    (p) =>
      (!env.connectionId || connector?.projectIds.includes(p.id)) &&
      (grant
        ? p.id === grant.projectId
        : !env.grants.some((item) => item.projectId === p.id)),
  );
  const options = folders(projects).filter(
    (item) => item.projectId === project,
  );
  const source = options.find((item) => item.key === folder);
  const valid =
    choices.some((p) => p.id === project) &&
    (coordinator
      ? destinations.length > 0
      : scope.length > 0 && (!local || source));
  return (
    <>
      <Choice
        label="Project"
        value={project}
        onChange={(v) => {
          setProject(v);
          setIsolated(false);
          setFolder("");
        }}
        disabled={!!grant}
      >
        <option value="">Choose a project</option>
        {choices.map((p) => (
          <option value={p.id} key={p.id}>
            {p.name}
          </option>
        ))}
      </Choice>
      {!choices.length && (
        <p>
          No other projects are available for this connection. Check project
          membership and connector permissions.
        </p>
      )}
      {local && project && (
        <>
          <Choice label="Project folder" value={folder} onChange={setFolder}>
            <option value="">Choose a folder</option>
            {options.map((item) => (
              <option value={item.key} key={item.key}>
                {homeRelativePath(item.path)}
              </option>
            ))}
          </Choice>
          {!options.length && (
            <p>Connect a folder for this project on this Mac first.</p>
          )}
        </>
      )}
      {coordinator ? (
        <>
          <strong>Delegate to</strong>
          {(["local", "cloud"] as Kind[]).map((kind) => (
            <label key={kind} className="agent-check">
              <input
                type="checkbox"
                checked={destinations.includes(kind)}
                onChange={() =>
                  setDestinations((items) =>
                    items.includes(kind)
                      ? items.filter((i) => i !== kind)
                      : [...items, kind],
                  )
                }
              />
              {kind === "local" ? "Local agents" : "Cloud agents"}
            </label>
          ))}
          <p>
            May coordinate and delegate requests in this project. Cannot perform
            or review technical work.
          </p>
        </>
      ) : (
        <>
          <strong>Allowed work</strong>
          {env.operations.map((op) => (
            <label key={op} className="request-permission">
              <Switch
                checked={scope.includes(op)}
                disabled={!!grant}
                onChange={() =>
                  setScope((items) =>
                    items.includes(op)
                      ? items.filter((item) => item !== op)
                      : [...items, op],
                  )
                }
              />
              {operations[op]}
            </label>
          ))}
          {canIsolate && (
            <>
              <label className="request-permission" htmlFor={id}>
                <Switch
                  id={id}
                  checked={isolated}
                  onChange={() => setIsolated(!isolated)}
                />
                Allow isolated Git worktrees
              </label>
              <p>
                Run up to two tasks at once in separate folders from the same
                committed revision. Uncommitted edits stay in your original
                folder.
              </p>
            </>
          )}
          {!local ? (
            <p>
              The paired Mac must approve this folder and these permissions
              before work can start.
            </p>
          ) : (
            <p>
              {env.kind === "cloud"
                ? "The assigned task and pinned Git revision will go to the configured cloud environment."
                : "This agent can access the selected folder."}{" "}
              Access applies to future assignments until you pause or revoke it.
            </p>
          )}
        </>
      )}
      <Button
        variant="primary"
        disabled={!valid}
        onClick={() =>
          submit({
            action: grant ? "approveAgent" : "grantAgent",
            environmentId: env.id,
            executorId: grant?.id ?? id,
            ...(grant && { approvalRevision: grant.approvalRevision }),
            projectId: project,
            operations: scope,
            ...(canIsolate && { allowWorktree: isolated }),
            ...(coordinator && { destinations }),
            confirmed: true,
            ...(source?.sourceId && { sourceId: source.sourceId }),
          })
        }
      >
        {grant ? "Approve folder" : local ? "Grant access" : "Add project"}
      </Button>
    </>
  );
}
