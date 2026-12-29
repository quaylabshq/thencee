import { useQuery, useQueryClient } from "@tanstack/react-query";
import { listen } from "@tauri-apps/api/event";
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { Project } from "../../types.js";
import { useWorkspaceScope } from "../platform/workspace-cache.js";
import {
  agentFolders as folders,
  homeRelativePath,
} from "../projects/project-sources.js";
import { PlanQuestions } from "../sessions/live/plan-questions.js";
import type { PlanQuestion } from "../sessions/live/session.js";
import { Button } from "../ui/button.js";
import { Field } from "../ui/field.js";
import { IconButton } from "../ui/icon-button.js";
import { InboxDeviceIcon, InboxApprovalIcon } from "./inbox-icons.js";
import { Modal } from "../ui/modal.js";
import { Switch } from "../ui/switch.js";
import { TextField } from "../ui/text-field.js";
import {
  operations,
  providerNames,
  type Operation,
  type Provider,
} from "./inbox-routing.js";
import {
  inboxAccessLost,
  inboxFailure,
  inboxRequest,
  type InboxAccount,
} from "./use-inbox.js";

const status = {
  connecting: "Connecting",
  ready: "Ready",
  running: "Working",
  approval: "Needs approval",
  paused: "Disabled",
  offline: "Offline",
  blocked: "Blocked",
};
interface LocalApproval {
  id: string;
  description: string;
  questions?: PlanQuestion[];
}
interface LocalExecutor {
  environmentId?: string;
  id: string;
  projectId: string;
  sourceId?: string | null;
  provider: Provider;
  name: string;
  folder: string;
  operations: Operation[];
  state: keyof typeof status;
  assignmentId?: string;
  sessionId?: string;
  approval?: LocalApproval;
  approvals?: {
    assignmentId: string;
    sessionId?: string;
    approval: LocalApproval;
  }[];
  summary?: string;
  retrying?: boolean;
}
interface Device {
  providers: Provider[];
  executors: LocalExecutor[];
}

type Change =
  | {
      action: "enableExecutor";
      projectId: string;
      sourceId?: string;
      provider: Provider;
      name: string;
      operations: Operation[];
      confirmed: true;
    }
  | { action: "disableExecutor"; executorId: string }
  | {
      action: "executorApproval";
      executorId: string;
      approvalId: string;
      assignmentId?: string;
      allow: boolean;
      answers?: Record<string, string[]>;
    };

function useDevice(account: InboxAccount, enabled: boolean) {
  const client = useQueryClient();
  const scope = useWorkspaceScope();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);
  const key = ["inbox", scope, "localExecutors"];
  const query = useQuery({
    queryKey: key,
    enabled,
    gcTime: 0,
    retry: false,
    queryFn: () =>
      inboxRequest<Device>(account, "localExecutors", { agentVersion: 1 }),
  });
  useEffect(() => {
    if (!enabled) return;
    const listening = listen("inbox-executors-changed", () => {
      void client.invalidateQueries({
        queryKey: ["inbox", scope, "localExecutors"],
      });
      void client.invalidateQueries({ queryKey: ["inbox", scope, "workers"] });
    }).catch(() => {
      setError(
        "Live updates are unavailable. Refresh agents to check for approvals.",
      );
    });
    return () => {
      void listening.then((stop) => stop?.());
    };
  }, [enabled, client, scope]);

  async function change({ action, ...input }: Change) {
    if (inFlight.current || !enabled) return false;
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await inboxRequest<Device>(
        account,
        action,
        action === "executorApproval" &&
          "executorId" in input &&
          query.data?.executors.some(
            (item) => item.id === input.executorId && item.environmentId,
          )
          ? { ...input, agentVersion: 1 }
          : input,
      );
      await client.cancelQueries({ queryKey: key });
      client.setQueryData(key, result);
      void client.invalidateQueries({ queryKey: key });
      void client.invalidateQueries({ queryKey: ["inbox", scope, "workers"] });
      return true;
    } catch (reason) {
      setError(
        inboxAccessLost(reason)
          ? "Access changed. Check your account and refresh."
          : inboxFailure(reason, "conflict")
            ? "The agent changed. Check its status and try again."
            : inboxFailure(reason, "invalid_submission")
              ? "Check the folder and agent permissions, then try again."
              : "Couldn’t confirm the change. Refresh and check the agent before retrying.",
      );
      await query.refetch();
      return false;
    } finally {
      setBusy(false);
      inFlight.current = false;
    }
  }
  function refresh() {
    setError("");
    void query.refetch();
  }
  return {
    account,
    data: enabled && !inboxAccessLost(query.error) ? query.data : undefined,
    change,
    busy,
    refresh,
    error:
      error ||
      (query.isError
        ? "Couldn’t check local agents. Reconnect and try again."
        : ""),
  };
}
const Context = createContext<ReturnType<typeof useDevice> | null>(null);
export function LocalAgents({
  account,
  enabled,
  children,
}: {
  account: InboxAccount;
  enabled: boolean;
  children: ReactNode;
}) {
  const device = useDevice(account, enabled);
  return (
    <Context.Provider value={enabled ? device : null}>
      {children}
    </Context.Provider>
  );
}

export function useLocalAgents() {
  return useContext(Context);
}

export function pendingApprovals(item: LocalExecutor): LocalExecutor[] {
  if (item.approvals)
    return item.approvals.map((entry) => ({ ...item, ...entry }));
  return item.approval ? [item] : [];
}

export function Approval({ executor }: { executor: LocalExecutor }) {
  const device = useLocalAgents();
  const approval = executor.approval;
  if (!device || !approval) return null;
  const { busy, error, change } = device;
  const respond = (allow: boolean, answers?: Record<string, string[]>) =>
    void change({
      action: "executorApproval",
      executorId: executor.id,
      approvalId: approval.id,
      ...(executor.approvals && { assignmentId: executor.assignmentId }),
      allow,
      ...(answers && { answers }),
    });
  return (
    <div className="request-record request-agent-record" key={approval.id}>
      <strong>{executor.name} needs your approval</strong>
      <pre>{approval.description}</pre>
      {approval.questions?.length ? (
        <PlanQuestions
          inline
          key={approval.id}
          questions={approval.questions}
          busy={busy}
          error={error}
          onClose={() => respond(false)}
          respond={(reply) =>
            "skip" in reply ? respond(false) : respond(true, reply.answers)
          }
        />
      ) : (
        <div className="request-actions">
          <Button disabled={busy} onClick={() => respond(false)}>
            Deny
          </Button>
          <Button
            variant="primary"
            disabled={busy}
            onClick={() => respond(true)}
          >
            Allow once
          </Button>
        </div>
      )}
    </div>
  );
}

function EnableAgent({
  projects,
  done,
}: {
  projects: Project[];
  done: () => void;
}) {
  const device = useLocalAgents()!;
  const { data, busy, change } = device;
  const id = useId();
  const choices = folders(projects);
  const [selection, select] = useState(
    choices.length === 1 ? choices[0].key : "",
  );
  const [provider, setProvider] = useState<Provider | undefined>();
  const [name, setName] = useState("");
  const [scope, setScope] = useState<Operation[]>([]);
  const folder = choices.find((item) => item.key === selection);
  const installed = provider && data?.providers.includes(provider);
  const duplicate =
    folder &&
    data?.executors.some(
      (item) =>
        item.projectId === folder.projectId &&
        item.folder === folder.path &&
        item.provider === provider &&
        item.state !== "paused",
    );
  const canSave =
    folder && installed && scope.length > 0 && name.trim() && !duplicate;
  const edits = scope.includes("implement") || scope.includes("correct");
  async function enable() {
    if (!canSave || !provider || !folder) return;
    const saved = await change({
      action: "enableExecutor",
      projectId: folder.projectId,
      sourceId: folder.sourceId,
      provider,
      name: name.trim(),
      operations: scope,
      confirmed: true,
    });
    if (saved) done();
  }
  if (!choices.length)
    return <p>Connect a project folder on this device to enable an agent.</p>;
  if (!data?.providers.length)
    return (
      <p>
        Install and sign in to a supported coding agent on this device, then
        refresh.
      </p>
    );
  return (
    <>
      <Field label="Project folder" id={id} disabled={busy}>
        <select
          className="ui-field__input inbox-destination"
          id={id}
          disabled={busy}
          value={folder?.key ?? ""}
          onChange={(event) => select(event.target.value)}
        >
          <option disabled value="">
            Choose a folder
          </option>
          {choices.map((item) => (
            <option key={item.key} value={item.key}>
              {item.projectName} · {homeRelativePath(item.path)}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Installed agent" id={id + "-provider"} disabled={busy}>
        <select
          className="ui-field__input inbox-destination"
          id={id + "-provider"}
          disabled={busy}
          value={installed ? provider : ""}
          onChange={(event) => setProvider(event.target.value as Provider)}
        >
          <option disabled value="">
            Choose an agent
          </option>
          {data.providers.map((item) => (
            <option value={item} key={item}>
              {providerNames[item]}
            </option>
          ))}
        </select>
      </Field>
      {duplicate && (
        <p role="alert">
          Disable this agent before changing its access to this folder.
        </p>
      )}
      <TextField
        label="Agent name"
        disabled={busy}
        maxLength={80}
        value={name}
        onChange={(event) => setName(event.target.value)}
      />
      <strong>Allowed work</strong>
      {(Object.keys(operations) as Operation[]).map((op) => (
        <label key={op} className="request-permission">
          <Switch
            checked={scope.includes(op)}
            disabled={busy}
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
      <p>
        {edits
          ? "Allow changes to files in the selected folder."
          : "No file edits authorized."}{" "}
        This uses your signed-in account while Thencee is running. Results and
        evidence return to your private request. Merging, publishing and
        external messages require separate approval.
      </p>
      <Button
        variant="primary"
        disabled={busy || !canSave}
        onClick={() => void enable()}
      >
        {edits ? "Enable with file edits" : "Enable agent"}
      </Button>
    </>
  );
}

export function LocalAgentSetup({
  projects,
  compact,
}: {
  projects: Project[];
  compact: boolean;
}) {
  const device = useLocalAgents();
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [disabling, setDisabling] = useState("");
  if (!device) return null;
  const { data, busy, change, refresh, error } = device;
  const approvals = data?.executors.flatMap(pendingApprovals).length;
  const label = "Local agents" + (approvals ? " · " + approvals : "");
  const show = () => {
    setAdding(false);
    setDisabling("");
    setOpen(true);
  };
  return (
    <>
      {compact ? (
        <IconButton
          size="sm"
          icon={approvals ? InboxApprovalIcon : InboxDeviceIcon}
          aria-label={label}
          title={label}
          onClick={show}
        />
      ) : (
        <Button size="sm" onClick={show}>
          {label}
        </Button>
      )}
      {open && (
        <Modal
          title={adding ? "Enable a local agent" : "Local agents"}
          size="wide"
          closeDisabled={busy}
          onClose={() => setOpen(false)}
          error={error}
          fullWidthError
          footer={
            <Button disabled={busy} onClick={refresh}>
              Refresh agents
            </Button>
          }
        >
          <div className="request-panel">
            {!data && !error && <p role="status">Checking this device…</p>}
            {data && !adding && (
              <>
                {!data.executors.length && (
                  <p>
                    No local agents enabled. Choose a folder and the work you
                    want to allow.
                  </p>
                )}
                {data.executors
                  .filter((item) => !item.environmentId)
                  .map((item) => (
                    <section
                      key={item.id}
                      className="request-record request-agent-record"
                    >
                      <strong>
                        {item.name} · {providerNames[item.provider]} ·{" "}
                        {status[item.state]}
                      </strong>
                      <p>
                        {homeRelativePath(item.folder)} ·{" "}
                        {item.operations.map((op) => operations[op]).join(", ")}
                      </p>
                      {item.state === "blocked" &&
                      item.retrying &&
                      item.summary ? (
                        <p>{item.summary}</p>
                      ) : (
                        item.state === "blocked" && (
                          <p>
                            Check your connection, agent sign-in and folder
                            access. Disable and grant access again if the folder
                            changed.
                          </p>
                        )
                      )}
                      {item.state === "offline" && (
                        <p>Reconnect this device to pick up queued work.</p>
                      )}
                      {pendingApprovals(item).map((row) => (
                        <Approval
                          key={row.assignmentId ?? row.approval?.id}
                          executor={row}
                        />
                      ))}
                      {item.state !== "paused" &&
                        (disabling === item.id ? (
                          <>
                            <p role="alert">
                              Disabling {item.name} permanently removes its
                              access to this folder. It cancels unfinished
                              assignments and their active requests, including
                              other agents’ work on those requests. Enabling it
                              again requires a new grant and won’t transfer old
                              work.
                            </p>
                            <div className="request-actions">
                              <Button
                                disabled={busy}
                                onClick={() => setDisabling("")}
                              >
                                Keep enabled
                              </Button>
                              <Button
                                disabled={busy}
                                onClick={() => {
                                  void change({
                                    action: "disableExecutor",
                                    executorId: item.id,
                                  }).then((disabled) => {
                                    if (disabled) setDisabling("");
                                  });
                                }}
                              >
                                Disable and cancel work
                              </Button>
                            </div>
                          </>
                        ) : (
                          <Button
                            disabled={busy}
                            onClick={() => setDisabling(item.id)}
                          >
                            Disable {item.name}
                          </Button>
                        ))}
                    </section>
                  ))}
                <Button
                  variant="primary"
                  disabled={busy}
                  onClick={() => {
                    setDisabling("");
                    setAdding(true);
                  }}
                >
                  Enable a local agent
                </Button>
              </>
            )}
            {data && adding && (
              <EnableAgent projects={projects} done={() => setAdding(false)} />
            )}
          </div>
        </Modal>
      )}
    </>
  );
}
