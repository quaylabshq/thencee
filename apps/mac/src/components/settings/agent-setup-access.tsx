import {
  defaultWorkerSettings,
  type WorkerSettings,
} from "./worker-settings.js";
import { createRequestId } from "../../lib/request-id.js";
import type { Project } from "../../types.js";
import {
  agentPermissions,
  toggleAgentPermission,
  type Operation,
} from "../platform/agent-operations.js";
import { agentFolders, homeRelativePath } from "../projects/project-sources.js";
import type { Kind, Probe, Provider, Registry } from "./agent-registry.js";
import { Choice } from "./agent-setup.js";
import {
  Pick,
  EnvironmentIcon,
  environmentTitle,
} from "./agent-setup-parts.js";

export type Scope = { projectId: string; executorId: string; folder: string };
export type Plan = {
  localSettings: WorkerSettings;
  environmentId: string;
  label: string;
  connectionId: string;
  probe?: Probe;
  scopes: Scope[];
  operations: Operation[];
};
export function emptyPlan(provider: Provider, kind: Kind): Plan {
  return {
    environmentId: createRequestId(),
    localSettings: defaultWorkerSettings,
    label: environmentTitle(provider, kind),
    connectionId: "",
    scopes: [],
    operations: [],
  };
}
export const workLabels = {
  investigate: "Investigate",
  implement: "Implement",
  test: "Run tests",
  review: "Review",
  correct: "Correct changes",
};
export function selectedFolder(projects: Project[], scope: Scope) {
  return agentFolders(projects).find(
    (option) =>
      option.projectId === scope.projectId && option.key === scope.folder,
  );
}
function choices(data: Registry, plan: Plan) {
  const connector = data.connections.find(
    (item) => item.id === plan.connectionId,
  );
  return data.projects.filter(
    (p) => !plan.connectionId || connector?.projectIds.includes(p.id),
  );
}
export function ready(
  data: Registry,
  projects: Project[],
  plan: Plan,
  coordinator: boolean,
) {
  return (
    plan.scopes.length > 0 &&
    plan.scopes.every(
      (scope) =>
        choices(data, plan).some((p) => p.id === scope.projectId) &&
        (coordinator || selectedFolder(projects, scope)),
    ) &&
    (coordinator ||
      (plan.operations.length > 0 &&
        plan.operations.every((op) => plan.probe?.operations.includes(op))))
  );
}
export function AccessChoices({
  data,
  projects,
  provider,
  kind,
  plan,
  update,
}: {
  data: Registry;
  projects: Project[];
  provider: Provider;
  kind: Kind;
  plan: Plan;
  update: (patch: Partial<Plan>) => void;
}) {
  const coordinator = provider === "grok",
    options = choices(data, plan);
  return (
    <section
      className="agent-inset"
      aria-label={environmentTitle(provider, kind)}
    >
      {!coordinator && (
        <div className="agent-row">
          <EnvironmentIcon kind={kind} />
          <strong>{environmentTitle(provider, kind)}</strong>
          {!!plan.probe?.operations.length &&
            plan.probe.operations.every(
              (op) => op === "review" || op === "investigate",
            ) && <span className="agent-state">Read-only</span>}
        </div>
      )}
      <p>Projects</p>
      {options.map((p) => {
        const scope = plan.scopes.find((s) => s.projectId === p.id);
        const folders = agentFolders(projects).filter(
          (s) => s.projectId === p.id,
        );
        return (
          <div key={p.id} className="agent-fields">
            <Pick
              checked={!!scope}
              text={p.name}
              change={() =>
                update({
                  scopes: scope
                    ? plan.scopes.filter((s) => s !== scope)
                    : [
                        ...plan.scopes,
                        {
                          projectId: p.id,
                          executorId: createRequestId(),
                          folder: "",
                        },
                      ],
                })
              }
            />
            {scope &&
              !coordinator &&
              (folders.length ? (
                <Choice
                  label="Project folder"
                  value={scope.folder}
                  onChange={(folder) =>
                    update({
                      scopes: plan.scopes.map((s) =>
                        s === scope ? { ...s, folder } : s,
                      ),
                    })
                  }
                >
                  <option value="">Choose a folder</option>
                  {folders.map((item) => (
                    <option key={item.key} value={item.key}>
                      {homeRelativePath(item.path)}
                    </option>
                  ))}
                </Choice>
              ) : (
                <p>Connect a folder for this project on this Mac first.</p>
              ))}
          </div>
        );
      })}
      {!options.length && (
        <p>No eligible projects. Check membership and connector permissions.</p>
      )}
      {!coordinator && (
        <>
          <p className="agent-rule">
            {data.generalWorkVersion === 2 ? "Permissions" : "Allowed work"}
          </p>
          {agentPermissions(
            Object.keys(workLabels) as Operation[],
            data.generalWorkVersion,
            workLabels,
          ).map(({ label, operations }) => {
            const supported = operations.filter((op) =>
              plan.probe?.operations.includes(op),
            );
            return (
              <Pick
                key={label}
                text={label}
                checked={plan.operations.some((op) => supported.includes(op))}
                change={() =>
                  update({
                    operations: toggleAgentPermission(
                      plan.operations,
                      supported,
                    ),
                  })
                }
                disabled={!supported.length}
              />
            );
          })}
        </>
      )}
    </section>
  );
}
