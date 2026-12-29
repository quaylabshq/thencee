import { useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ScanEyeIcon, SquareTerminalIcon, WorkflowIcon } from "lucide-react";
import { useWorkspaceScope } from "../platform/workspace-cache.js";
import { useSessionMessages } from "../sessions/use-session-messages.js";
import { Button } from "../ui/button.js";
import { Field } from "../ui/field.js";
import { Icon } from "../ui/icon.js";
import { Switch } from "../ui/switch.js";
import {
  agentRows,
  assignmentStatus,
  executionLimit,
  operations,
  providerNames,
  resolveRoute,
  type Assignment,
  type Recipients,
} from "./inbox-routing.js";
import { Approval, useLocalAgents } from "./inbox-local.js";
import type { Work, Workers } from "./inbox-work.js";
import { inboxFailure, inboxRequest } from "./use-inbox.js";

export function useAssignment(agents: Recipients) {
  const [selection, setSelection] = useState(
    agents.direct.length === 1 ? agents.direct[0].id : "",
  );
  const [executorIds, setExecutors] = useState<string[]>([]);
  const [operation, setOperation] = useState("");
  const route = resolveRoute(agents, selection, executorIds, operation);
  const id = useId();
  const missing = executorIds.some(
    (executorId) => !agents.executors.some((item) => item.id === executorId),
  );
  function choose(value: string) {
    setSelection(value);
    setExecutors([]);
    setOperation("");
  }
  const fields = (busy: boolean) => (
    <>
      <Field id={id} label="Agent" disabled={busy}>
        <select
          id={id}
          className="ui-field__input inbox-destination"
          disabled={busy}
          value={route.workerId ? selection : ""}
          onChange={(event) => choose(event.target.value)}
        >
          <option value="" disabled>
            Choose an agent
          </option>
          {agents.direct.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name} ·{" "}
              {item.mode === "scheduled" ? "Every 5 minutes" : "Instant"}
            </option>
          ))}
          {agents.coordinators.map((item) => (
            <option key={item.id} value={"coordinated/" + item.id}>
              {item.name} · Coordinator
            </option>
          ))}
          {agents.executors.map((item) => (
            <option key={item.id} value={"local/" + item.id}>
              {item.name} · {providerNames[item.provider]} ·{" "}
              {item.kind === "cloud" && "Cloud · "}
              {item.online ? "Online" : "Offline"}
            </option>
          ))}
        </select>
      </Field>
      {selection && !route.workerId && (
        <p role="alert">
          That agent is unavailable. Choose another verified agent.
        </p>
      )}
      {route.coordinator && (
        <>
          <strong>Approved executors</strong>
          {agents.executors.map((item) => (
            <label className="request-permission" key={item.id}>
              <Switch
                disabled={
                  busy ||
                  (executorIds.length >= 16 && !executorIds.includes(item.id))
                }
                checked={executorIds.includes(item.id)}
                onChange={() =>
                  setExecutors((ids) =>
                    ids.includes(item.id)
                      ? ids.filter((value) => value !== item.id)
                      : [...ids, item.id],
                  )
                }
              />
              {item.name} · {providerNames[item.provider]} ·{" "}
              {item.kind === "cloud" && "Cloud · "}
              {item.online ? "Online" : "Offline"} ·{" "}
              {item.operations.map((op) => operations[op]).join(", ")}
            </label>
          ))}
          {missing && (
            <Button disabled={busy} onClick={() => setExecutors([])}>
              An executor is unavailable. Reset selection
            </Button>
          )}
          {agents.executors.length ? (
            <p>
              Choose one agent to investigate or test and a different agent to
              review. For a single agent, select it directly.
            </p>
          ) : (
            <p>
              Open Local agents in Inbox and enable an agent for this project.
            </p>
          )}
        </>
      )}
      {route.local && (
        <Field id={id + "-operation"} label="Operation" disabled={busy}>
          <select
            id={id + "-operation"}
            className="ui-field__input inbox-destination"
            disabled={busy}
            value={operation}
            onChange={(event) => setOperation(event.target.value)}
          >
            <option disabled value="">
              Choose an operation
            </option>
            {route.local.operations.map((op) => (
              <option key={op} value={op}>
                {operations[op]}
              </option>
            ))}
          </select>
        </Field>
      )}
      {route.details && (
        <p>
          {route.cloud
            ? "Enter the full Git commit in Revision. Cloud agents can investigate or review a clean checkout. Changes need an independent local reviewer. Keep each approved runner online."
            : executionLimit + " Offline agents wait until they reconnect."}
        </p>
      )}
    </>
  );
  return { ...route, fields };
}

export function AgentRows({
  work,
  state,
  owner,
}: {
  work: Work;
  state: Workers;
  owner: boolean;
}) {
  const device = useLocalAgents();
  const coordinator = state.coordinators?.find(
    (item) => item.id === work.workerId,
  );
  const approvals = owner
    ? device?.data?.executors.filter(
        (item) =>
          item.approval &&
          work.assignments?.some(
            (assignment) =>
              assignment.executorId === item.id &&
              assignment.id === item.assignmentId &&
              assignment.status === "running",
          ),
      )
    : [];
  return (
    <>
      {work.routing === "coordinated" && (
        <div className="request-agent-row">
          <Icon icon={WorkflowIcon} size="sm" />
          <span>{work.workerName} · Coordinator</span>
          <small>
            {coordinator?.status === "verified" ? "Available" : "Unavailable"}
          </small>
        </div>
      )}
      {agentRows(work, state.executors).map((row) => (
        <div key={row.id} className="request-agent-row">
          <Icon
            icon={row.review ? ScanEyeIcon : SquareTerminalIcon}
            size="sm"
          />
          <span>
            {row.name} · {row.role}
          </span>
          <small>
            {approvals?.some((item) => item.id === row.id)
              ? "Needs approval"
              : row.status}
          </small>
        </div>
      ))}
      {approvals?.map((executor) => (
        <Approval executor={executor} key={executor.id} />
      ))}
      {approvals?.length && device?.error ? (
        <p role="alert">
          {device.error}{" "}
          <Button onClick={device.refresh}>Refresh agents</Button>
        </p>
      ) : null}
    </>
  );
}

function LocalSession({ id, name }: { id: string; name: string }) {
  const session = useSessionMessages(id, "", "", true);
  return (
    <div className="request-record request-agent-record">
      {session.messages.map((message) => (
        <div key={message.index}>
          <strong>{message.role === "user" ? "Request" : name}</strong>
          <p>{message.text}</p>
        </div>
      ))}
      {session.loading ? (
        <p role="status">Reading session…</p>
      ) : session.removed ? (
        <p>Session removed from this device.</p>
      ) : (
        <>
          {session.error ? (
            <p role="alert">Couldn’t read this session.</p>
          ) : (
            !session.messages.length && <p>No turns yet.</p>
          )}
          <Button disabled={session.loading} onClick={session.retry}>
            {session.error ? "Retry" : "Refresh session"}
          </Button>
          {session.hasMore && !session.error && (
            <Button onClick={session.loadMore}>Load more</Button>
          )}
        </>
      )}
    </div>
  );
}

function SessionLink({
  item,
  projectId,
}: {
  item: Assignment;
  projectId: string;
}) {
  const device = useLocalAgents();
  const scope = useWorkspaceScope();
  const [open, setOpen] = useState(false);
  const session = useQuery({
    queryKey: [
      "inbox",
      scope,
      "session",
      projectId,
      item.executorId,
      item.id,
      item.sessionId,
    ],
    enabled: open && !!device,
    gcTime: 0,
    retry: false,
    queryFn: () =>
      inboxRequest<{ resourceId: string }>(device!.account, "executorSession", {
        ...(item.environmentId ? { agentVersion: 1 } : {}),
        projectId,
        executorId: item.executorId,
        assignmentId: item.id,
        sessionId: item.sessionId,
      }),
  });
  if (!device) return null;
  return (
    <>
      <Button aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? "Hide session" : "Open session"}
      </Button>
      {open &&
        (session.isError ? (
          <p role="alert">
            {inboxFailure(session.error, "conflict")
              ? "Session is still being indexed."
              : "Session unavailable. Check the device that ran this assignment."}{" "}
            <Button onClick={() => void session.refetch()}>Try again</Button>
          </p>
        ) : session.data ? (
          <LocalSession
            key={session.data.resourceId}
            id={session.data.resourceId}
            name={item.name}
          />
        ) : (
          <p role="status">Opening session…</p>
        ))}
    </>
  );
}

export function AssignmentDetails({
  work,
  projectId,
}: {
  work: Work;
  projectId?: string | null;
}) {
  return (
    <>
      {work.routing === "coordinated" && (
        <strong>Coordinated by {work.workerName}</strong>
      )}
      {!work.assignments?.length && <p>Waiting for an assignment.</p>}
      {work.assignments?.map((item) => (
        <section className="request-record request-agent-record" key={item.id}>
          <strong>
            {item.name} · {operations[item.operation]} ·{" "}
            {assignmentStatus[item.status]}
          </strong>
          <small>
            {providerNames[item.provider]}
            {item.verdict && " · " + item.verdict}
          </small>
          {work.brief?.steps
            ?.filter((step) => item.stepIds?.includes(step.id))
            .map((step) => (
              <p key={step.id}>{step.label}</p>
            ))}
          {item.stepEvidence?.map(
            (step) =>
              step.evidence && (
                <p key={step.id}>
                  {work.brief?.steps?.find((entry) => entry.id === step.id)
                    ?.label || "Step"}{" "}
                  · {step.evidence}
                </p>
              ),
          )}
          {item.snapshot && (
            <small>
              Workspace snapshot · <code>{item.snapshot}</code>
            </small>
          )}
          {item.attemptHistory?.map((attempt) => (
            <small key={attempt.fence}>
              Attempt {attempt.fence} · {attempt.outcome || "In progress"}
            </small>
          ))}
          {item.summary && <p>{item.summary}</p>}
          {item.question && <p>{item.question}</p>}
          {item.result && <p>{item.result}</p>}
          {item.evidence && <p>Evidence · {item.evidence}</p>}
          {item.error && <p role="alert">{item.error}</p>}
          {item.kind !== "cloud" && item.sessionId && projectId && (
            <SessionLink item={item} projectId={projectId} />
          )}
        </section>
      ))}
    </>
  );
}
