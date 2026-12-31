import { useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ScanEyeIcon, SquareTerminalIcon, WorkflowIcon } from "lucide-react";
import { useWorkspaceScope } from "../platform/workspace-cache.js";
import { useSessionMessages } from "../sessions/use-session-messages.js";
import { Button } from "../ui/button.js";
import { Field } from "../ui/field.js";
import { Icon } from "../ui/icon.js";
import { Modal } from "../ui/modal.js";
import {
  agentRows,
  assignmentStatus,
  deliveryNotice,
  assignmentLabel,
  assignmentChoices,
  providerNames,
  type Assignment,
  type Recipients,
} from "./inbox-routing.js";
import { Approval, useLocalAgents } from "./inbox-local.js";
import type { Work, Workers } from "./inbox-work.js";
import { inboxFailure, inboxRequest } from "./use-inbox.js";

export function useAssignment(agents: Recipients) {
  const choices = assignmentChoices(agents);
  const [selection, setSelection] = useState(
    agents.direct.length === 1 ? agents.direct[0].id : "",
  );
  const selected = choices.find((choice) => choice.id === selection);
  const id = useId();
  const fields = (busy: boolean) => (
    <>
      <Field id={id} label="Agent" disabled={busy}>
        <select
          id={id}
          className="th-field__input inbox-destination"
          disabled={busy}
          value={selected ? selection : ""}
          onChange={(event) => setSelection(event.target.value)}
        >
          <option value="" disabled>
            Choose an agent
          </option>
          {(["Agents", "Local agents", "Coordinators"] as const).map(
            (group) => {
              const items = choices.filter((choice) => choice.group === group);
              return (
                items.length > 0 && (
                  <optgroup key={group} label={group}>
                    {items.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.label}
                      </option>
                    ))}
                  </optgroup>
                )
              );
            },
          )}
        </select>
      </Field>
      {selection && !selected && (
        <p role="alert">
          That assignment is unavailable. Choose another agent.
        </p>
      )}
      {!choices.length && (
        <p>No approved agents can take this work. Check access in My Agents.</p>
      )}
    </>
  );
  return {
    workerId: selected?.route.workerId,
    ready: selected?.route.ready ?? false,
    details: selected?.route.details,
    fields,
  };
}

export function AgentApprovals({ work }: { work: Work }) {
  const device = useLocalAgents();
  const approvals = device?.data?.executors.filter(
    (item) =>
      item.approval &&
      work.assignments?.some(
        (assignment) =>
          assignment.executorId === item.id &&
          assignment.id === item.assignmentId &&
          assignment.status === "running",
      ),
  );
  return (
    <>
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

export function SessionLink({
  item,
  projectId,
  dialog = false,
}: {
  item: Assignment;
  projectId: string;
  dialog?: boolean;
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
  const content = session.isError ? (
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
  );
  return (
    <>
      <Button
        aria-expanded={open}
        aria-haspopup={dialog ? "dialog" : undefined}
        onClick={() => setOpen(!open)}
      >
        {open && !dialog ? "Hide session" : "Open session"}
      </Button>
      {open &&
        (dialog ? (
          <Modal
            title={`${item.name} · session`}
            onClose={() => setOpen(false)}
            footer={
              <Button variant="primary" onClick={() => setOpen(false)}>
                Close
              </Button>
            }
          >
            <div className="request-panel">
              <div className="request-record">
                <small>Operation</small>
                <p>{assignmentLabel(item.operation)}</p>
                {item.sessionId && (
                  <>
                    <small>Session</small>
                    <p>{item.sessionId}</p>
                  </>
                )}
                {item.summary && (
                  <>
                    <small>Current work</small>
                    <p>{item.summary}</p>
                  </>
                )}
              </div>
              {content}
            </div>
          </Modal>
        ) : (
          content
        ))}
    </>
  );
}

export function AssignmentDetails({
  work,
  projectId,
  directory,
}: {
  work: Work;
  projectId?: string | null;
  directory?: Workers;
}) {
  const coordinator = directory?.coordinators?.find(
    (item) => item.id === work.workerId,
  );
  return (
    <>
      {work.routing === "coordinated" && (
        <div className="request-agent-row">
          <Icon icon={WorkflowIcon} size="sm" />
          <strong>{work.workerName} · Coordinator</strong>
          {coordinator && (
            <small>
              {coordinator.status === "verified" ? "Available" : "Unavailable"}
            </small>
          )}
        </div>
      )}
      {directory &&
        agentRows(work, directory.executors)
          .filter(
            (row) =>
              !work.assignments?.some((item) => item.executorId === row.id),
          )
          .map((row) => (
            <div key={row.id} className="request-agent-row">
              <Icon
                icon={row.review ? ScanEyeIcon : SquareTerminalIcon}
                size="sm"
              />
              <span>
                {row.name} · {row.role}
              </span>
              <small>{row.status}</small>
            </div>
          ))}
      {!work.assignments?.length && <p>Waiting for an assignment.</p>}
      {work.assignments?.map((item) => (
        <section className="request-record request-agent-record" key={item.id}>
          <strong>
            {item.name} · {assignmentLabel(item.operation)} ·{" "}
            {assignmentStatus(work, item.status)}
          </strong>
          <small>
            {item.provider === "mcp" ? "MCP" : providerNames[item.provider]}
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
          {item.summary &&
            item.summary.trim() !== item.error?.trim() &&
            !deliveryNotice(item) &&
            !(work.brief?.inboxThread && (item.question || item.result)) && (
              <p>{item.summary}</p>
            )}
          {item.question && <p>{item.question}</p>}
          {item.result && <p>{item.result}</p>}
          {item.evidence && <p>Evidence · {item.evidence}</p>}
          {(deliveryNotice(item) || item.error) && (
            <p role="alert">{deliveryNotice(item) || item.error}</p>
          )}
          {item.provider !== "mcp" &&
            item.kind !== "cloud" &&
            item.sessionId &&
            projectId && <SessionLink item={item} projectId={projectId} />}
        </section>
      ))}
    </>
  );
}
