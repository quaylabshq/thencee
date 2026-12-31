import {
  AlertCircleIcon,
  ArrowUpIcon,
  BotIcon,
  CheckCircle2Icon,
  CircleIcon,
  Clock3Icon,
  FileTextIcon,
  MessageSquareIcon,
  PanelRightIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  UsersIcon,
  XIcon,
  ArrowUpRightIcon,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Button } from "../ui/button.js";
import { Icon } from "../ui/icon.js";
import { IconButton } from "../ui/icon-button.js";
import { Modal } from "../ui/modal.js";
import { SegmentedControl } from "../ui/segmented-control.js";
import { AgentApprovals, SessionLink } from "./inbox-agents.js";
import { useLocalAgents } from "./inbox-local.js";
import { OwnerReview } from "./inbox-owner-review.js";
import {
  RequestPanel,
  requestTime,
  type Change,
  type Panel,
} from "./inbox-request-panels.js";
import {
  agentRows,
  availableAgents,
  deliveryNotice,
  executionProgress,
  lastAssignment,
  recoveryAction,
  stepAttribution,
  type Assignment,
} from "./inbox-routing.js";
import { useWorkMutation, type Work, type Workers } from "./inbox-work.js";
import {
  inboxFailure,
  type InboxAccount,
  type InboxDetail,
  type InboxMessage,
} from "./use-inbox.js";
import "./inbox-request.css";

type LocalApprovalState = {
  id: string;
  assignmentId?: string;
  approval?: unknown;
};

export function hasLocalApproval(
  work?: Work,
  executors?: LocalApprovalState[],
) {
  return Boolean(
    !work?.decisionOnly &&
    executors?.some(
      (executor) =>
        executor.approval &&
        work?.assignments?.some(
          (assignment) =>
            assignment.executorId === executor.id &&
            assignment.id === executor.assignmentId &&
            assignment.status === "running",
        ),
    ),
  );
}

function coordinating(work?: Work | null) {
  return work?.routing === "coordinated" &&
    ["queued", "running", "delivered"].includes(work.status)
    ? work.assignments?.find((item) => item.status === "waiting")
    : undefined;
}

export function requestStatus(work: Work, hasApproval = false) {
  const { status, brief, assignments } = work;
  if (status === "cancelled") return "Cancelled";
  if (status === "finished") return "Completed";
  if (work.decisionOnly) return "Private decision";
  if (hasApproval) return "Permission needed";
  if (status === "waiting" || (status === "blocked" && brief?.prompt)) {
    if (brief?.ownerReview) return "Review ready";
    switch (brief?.prompt?.kind) {
      case "access":
        return "Permission needed";
      case "event":
        return "Waiting for event";
      case "decision":
        return "Decision needed";
      default:
        return "Waiting for you";
    }
  }
  if (coordinating(work)) return "Waiting for coordinator";
  if (
    (status === "queued" || status === "delivered") &&
    assignments?.some((item) => item.status === "running")
  )
    return "In progress";
  if (status === "queued" && brief?.operation === "resume") return "Resuming";
  if (status === "queued") return "Queued";
  if (status === "delivered" || status === "running") return "In progress";
  return status === "attention" ? "Needs recovery" : "Blocked";
}

export function workGroup(
  work: Work,
  hasApproval = false,
): "Needs you" | "Working" | "Done" {
  if (["finished", "cancelled"].includes(work.status)) return "Done";
  if (work.decisionOnly || hasApproval) return "Needs you";
  if (
    ["blocked", "waiting"].includes(work.status) &&
    work.brief?.prompt?.kind === "event" &&
    work.brief.nextOwner !== "You"
  )
    return "Working";
  if (["waiting", "blocked", "attention"].includes(work.status))
    return "Needs you";
  return "Working";
}

export function checkpointProgress(work: Work) {
  if (work.decisionOnly) return { completed: 0, total: 0 };
  const brief = work.brief;
  const total = brief?.steps?.length || brief?.total || 0;
  const completed = brief?.steps?.length
    ? brief.steps.filter((step) => step.status === "done").length
    : (brief?.completed ?? 0);
  return { completed: Math.min(completed, total), total };
}

function requestTone(work: Work, hasApproval = false) {
  const group = workGroup(work, hasApproval);
  if (group === "Needs you")
    return work.status === "attention" ||
      (work.status === "blocked" && !work.brief?.prompt)
      ? "danger"
      : "warning";
  if (group === "Done") return work.status === "finished" ? "success" : "muted";
  return requestStatus(work, hasApproval) === "Queued" ? "muted" : "accent";
}

function Section({
  title,
  action,
  children,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="work-panel-section" aria-label={title}>
      <h3>
        {title}
        {action}
      </h3>
      {children}
    </section>
  );
}

function PanelLink({
  children,
  onClick,
  label,
}: {
  children: ReactNode;
  onClick: () => void;
  label?: string;
}) {
  return (
    <Button
      size="sm"
      variant="tertiary"
      className="work-panel-link"
      onClick={onClick}
      aria-label={label}
    >
      {children}
    </Button>
  );
}

function DetailFact({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return children ? (
    <div className="work-panel-fact">
      <small>{label}</small>
      <span>{children}</span>
    </div>
  ) : null;
}

function Status({
  label,
  tone,
  live,
}: {
  label: string;
  tone: string;
  live?: boolean;
}) {
  return (
    <span
      className="work-panel-status"
      data-tone={tone}
      role={live ? "status" : undefined}
    >
      <span aria-hidden="true" />
      {label}
    </span>
  );
}

type Agent = {
  id: string;
  name: string;
  role: string;
  location?: string;
  status: string;
  assignment?: Assignment;
};

function workAgents(
  work: Work,
  state: Workers,
  executors?: LocalApprovalState[],
): Agent[] {
  const rows = agentRows(work, state.executors).map((row) => {
    const assignment = work.assignments
      ?.filter((item) => item.executorId === row.id)
      .reduce<Assignment | undefined>((previous, item) => {
        if (
          previous?.status === "waiting" ||
          (previous?.status === "running" && item.status !== "waiting")
        )
          return previous;
        return item;
      }, undefined);
    const executor = state.executors?.find((item) => item.id === row.id);
    const kind = assignment?.kind ?? executor?.kind;
    return {
      ...row,
      status: hasLocalApproval(
        work,
        executors?.filter((item) => item.id === row.id),
      )
        ? "Permission needed"
        : row.status,
      assignment,
      location:
        assignment?.environmentName ||
        executor?.environmentName ||
        (kind === "cloud" ? "Cloud" : kind === "local" ? "Local" : undefined),
    };
  });
  if (work.routing === "local" && rows.length > 0) return rows;
  const worker = [...state.workers, ...(state.coordinators ?? [])].find(
    (item) => item.id === work.workerId,
  );
  return [
    {
      id: work.workerId,
      name: work.workerName,
      role: work.routing === "coordinated" ? "Coordinator" : "Assigned agent",
      location: worker?.mode === "bridge" ? "Local" : undefined,
      status:
        work.routing === "coordinated" && requestStatus(work) === "In progress"
          ? "Coordinating"
          : requestStatus(work),
    },
    ...rows,
  ];
}

function agentTone(status: string) {
  if (["Finished", "Completed"].includes(status)) return "success";
  if (["Working", "In progress", "Resuming", "Coordinating"].includes(status))
    return "accent";
  if (["Blocked", "Failed", "Needs recovery"].includes(status)) return "danger";
  if (
    [
      "Waiting for you",
      "Decision needed",
      "Permission needed",
      "Review ready",
    ].includes(status)
  )
    return "warning";
  return "muted";
}

function AgentRows({
  agents,
  select,
}: {
  agents: Agent[];
  select: (id: string) => void;
}) {
  return (
    <div className="work-panel-agents">
      {agents.map((agent) => (
        <div className="work-panel-agent" key={agent.id}>
          <span className="work-panel-agent-icon">
            <Icon icon={BotIcon} size="sm" />
          </span>
          <div className="work-panel-agent-text">
            <bdi>{agent.name}</bdi>
            <small>
              {[agent.role, agent.location].filter(Boolean).join(" · ")}
            </small>
            <PanelLink onClick={() => select(agent.id)}>
              {agent.assignment?.sessionId ? "View session" : "View agent"}
              <Icon icon={ArrowUpRightIcon} size="sm" />
            </PanelLink>
          </div>
          <Status label={agent.status} tone={agentTone(agent.status)} />
        </div>
      ))}
    </div>
  );
}

function Checkpoints({
  work,
  open,
}: {
  work: Work;
  open: (panel: Panel) => void;
}) {
  const steps = work.brief?.steps ?? [];
  return steps.length ? (
    <Section
      title="Checkpoints"
      action={
        <PanelLink
          label="View checkpoint details"
          onClick={() => open("Progress")}
        >
          {checkpointProgress(work).completed}/{steps.length}
        </PanelLink>
      }
    >
      <div className="work-panel-checkpoints">
        {steps.map((step) => {
          const attribution = stepAttribution(work, step);
          return (
            <div
              className="work-panel-checkpoint"
              key={step.id}
              data-step={step.status}
            >
              <Icon
                size="sm"
                icon={
                  step.status === "done"
                    ? CheckCircle2Icon
                    : step.status === "active"
                      ? Clock3Icon
                      : step.status === "blocked"
                        ? AlertCircleIcon
                        : CircleIcon
                }
              />
              <span>
                {step.label}
                {attribution && <small>{attribution}</small>}
              </span>
            </div>
          );
        })}
      </div>
    </Section>
  ) : null;
}

function Evidence({
  work,
  open,
}: {
  work: Work;
  open: (panel: Panel) => void;
}) {
  const items = work.assignments?.filter(
    (item) => item.evidence || item.result || item.stepEvidence?.length,
  );
  const proof = work.evidence || work.brief?.proof;
  const steps = work.brief?.steps?.filter((step) => step.evidence) ?? [];
  if (!proof && !items?.length && !steps.length) return null;
  return (
    <Section
      title="Evidence"
      action={
        <PanelLink
          label="View test evidence"
          onClick={() => open("Test evidence")}
        >
          {Number(Boolean(proof)) + (items?.length ?? 0) + steps.length}
        </PanelLink>
      }
    >
      {proof && <p className="work-panel-evidence">{proof}</p>}
      {items?.map((item) => (
        <div className="work-panel-item" key={item.id}>
          <Icon icon={FileTextIcon} size="sm" />
          <span>
            {item.name}
            <small>{item.evidence || item.result || item.operation}</small>
          </span>
        </div>
      ))}
      {steps.map((step) => (
        <div className="work-panel-item" key={step.id}>
          <Icon icon={FileTextIcon} size="sm" />
          <span>
            {step.label}
            <small>{step.evidence}</small>
          </span>
        </div>
      ))}
    </Section>
  );
}

function Details({
  message,
  work,
  state,
  agents,
  open,
  select,
}: {
  message: InboxDetail;
  work?: Work;
  state: Workers;
  agents: Agent[];
  open: (panel: Panel) => void;
  select: (id: string) => void;
}) {
  const brief = work?.brief;
  return (
    <>
      <Section title="Conversation">
        <DetailFact label="Subject">{message.title}</DetailFact>
        <DetailFact label="From">{message.authorName}</DetailFact>
        <DetailFact label="Project">
          {message.projectName || "Only me"}
        </DetailFact>
        <DetailFact label="Created">
          {requestTime(message.createdAt)}
        </DetailFact>
        <DetailFact label="Assigned to">
          {message.assignedAgentName ||
            work?.workerName ||
            message.claimedByName}
        </DetailFact>
      </Section>
      {work && (
        <Section title="Work context">
          <DetailFact label="Instructions">{work.goal}</DetailFact>
          {!brief?.decisions?.length && (
            <DetailFact label="Your answer">{work.answer}</DetailFact>
          )}
          <DetailFact label="Target">{brief?.target}</DetailFact>
          <DetailFact label="Revision">{brief?.revision}</DetailFact>
          <DetailFact label="Deliverable">{brief?.deliverable}</DetailFact>
          <DetailFact label="Limits">{brief?.limits}</DetailFact>
          <DetailFact label="Next owner">{brief?.nextOwner}</DetailFact>
          <DetailFact label="Active decisions">
            {brief?.activeDecisions?.join("\n")}
          </DetailFact>
          <DetailFact label="Pending">{brief?.pending?.join("\n")}</DetailFact>
          <PanelLink onClick={() => open("Test evidence")}>
            Test evidence
          </PanelLink>
          <PanelLink onClick={() => open("Request brief")}>
            Request brief
          </PanelLink>
          <PanelLink onClick={() => open("Source threads")}>
            {brief?.linked?.length ? "Source threads" : "Source thread"}
          </PanelLink>
          {Boolean(brief?.decisions?.length) && (
            <PanelLink onClick={() => open("Decisions")}>Decisions</PanelLink>
          )}
          {Boolean(brief?.activity?.length || state.history?.length) && (
            <PanelLink onClick={() => open("Activity")}>
              Recent activity
            </PanelLink>
          )}
          {brief?.draft && (
            <PanelLink onClick={() => open("Issue draft")}>
              Issue draft
            </PanelLink>
          )}
          {brief?.decisions?.some(
            (item) =>
              item.prompt?.kind === "url" && !item.replacedBy && !item.outdated,
          ) && (
            <PanelLink onClick={() => open("Issue link")}>Issue link</PanelLink>
          )}
        </Section>
      )}
      {agents.length > 0 && (
        <Section title="Participants">
          <AgentRows agents={agents} select={select} />
        </Section>
      )}
    </>
  );
}

function AgentView({
  message,
  work,
  agents,
  selected,
  select,
  open,
}: {
  message: InboxDetail;
  work?: Work;
  agents: Agent[];
  selected: string;
  select: (id: string) => void;
  open: (panel: Panel) => void;
}) {
  const agent = agents.find((item) => item.id === selected) ?? agents[0];
  const assignment = agent?.assignment;
  if (!agent || !work)
    return <p className="work-panel-muted">No assigned agents yet.</p>;
  return (
    <>
      <Section
        title="Assigned agent"
        action={
          <PanelLink onClick={() => open("Agents")}>All agents</PanelLink>
        }
      >
        {agents.length > 1 && (
          <select
            aria-label="Assigned agent"
            value={agent.id}
            onChange={(event) => select(event.target.value)}
          >
            {agents.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        )}
        <div className="work-panel-agent">
          <span className="work-panel-agent-icon">
            <Icon icon={BotIcon} size="sm" />
          </span>
          <div className="work-panel-agent-text">
            <bdi>{agent.name}</bdi>
            <small>
              {[agent.role, agent.location].filter(Boolean).join(" · ")}
            </small>
          </div>
          <Status label={agent.status} tone={agentTone(agent.status)} />
        </div>
        <DetailFact label="Current work">
          {assignment?.question ||
            assignment?.summary ||
            work.summary ||
            work.goal}
        </DetailFact>
        <DetailFact label="Target">{work.brief?.target}</DetailFact>
        <DetailFact label="Revision">{work.brief?.revision}</DetailFact>
        <DetailFact label="Active rule">
          {work.brief?.activeDecisions?.join("\n") || work.brief?.limits}
        </DetailFact>
        <DetailFact label="Pending">
          {work.brief?.pending?.join("\n")}
        </DetailFact>
        <DetailFact label="Next owner">{work.brief?.nextOwner}</DetailFact>
        <DetailFact label="Operation">
          {assignment?.operation || work.brief?.operation}
        </DetailFact>
      </Section>
      {assignment && (
        <Section title="Agent session">
          <div className="work-panel-session">
            <DetailFact label="Session">{assignment.sessionId}</DetailFact>
            <DetailFact label="Last action">
              {assignment.error || assignment.result || assignment.summary}
            </DetailFact>
            {assignment.sessionId && message.projectId && (
              <SessionLink
                item={assignment}
                projectId={message.projectId}
                dialog
              />
            )}
          </div>
        </Section>
      )}
      {assignment?.evidence && (
        <Section title="Evidence">
          <p>{assignment.evidence}</p>
        </Section>
      )}
      <PanelLink onClick={() => open("Agent payload")}>View payload</PanelLink>
    </>
  );
}

interface RequestProps {
  account: InboxAccount;
  message: InboxDetail;
  messages: InboxMessage[];
  state: Workers;
  refreshFailed: boolean;
  refresh: () => void;
  source: (id: string) => void;
  onClose: () => void;
  onWorkload: () => void;
  assignRequest?: number;
  onAssignOpened?: () => void;
}

const tabs = ["Progress", "Details", "Agent view"] as const;
type Tab = (typeof tabs)[number];
type Dialog = Panel | "owner-review" | "permission";

export function InboxRequest(props: RequestProps) {
  const { state, message } = props;
  return (
    <RequestView
      {...props}
      key={JSON.stringify([
        message.id,
        state.work?.id,
        state.work?.decisionOnly,
      ])}
    />
  );
}

function RequestView({
  account,
  message,
  messages,
  state,
  refreshFailed,
  refresh,
  source,
  onClose,
  onWorkload,
  assignRequest,
  onAssignOpened,
}: RequestProps) {
  const { work } = state;
  const brief = work?.brief ?? {};
  const [tab, setTab] = useState<Tab>("Progress");
  const [selected, setSelected] = useState("");
  const [panel, setPanel] = useState<Dialog>();
  const [openedAt, setOpenedAt] = useState<number>();
  const [openedRevision, setOpenedRevision] = useState<number>();
  const [note, setNote] = useState("");
  const device = useLocalAgents();
  const hasApproval = hasLocalApproval(work, device?.data?.executors);
  const { mutation, submit } = useWorkMutation(
    account,
    message,
    state.agentVersion,
  );
  const busy = mutation.isPending || refreshFailed;
  const staleEditor =
    (openedAt !== work?.version ||
      (panel === "Assign agent" && openedRevision !== message.revision)) &&
    (typeof panel === "object" ||
      panel === "Progress" ||
      panel === "Test evidence" ||
      panel === "Source threads" ||
      panel === "Edit brief" ||
      panel === "Cancel work" ||
      panel === "Assign agent" ||
      panel === "owner-review");
  const open = (next: Dialog) => {
    if (mutation.isPending) return;
    mutation.reset();
    setOpenedAt(work?.version);
    setOpenedRevision(message.revision);
    setPanel(next);
  };
  const close = () => {
    if (!mutation.isPending) setPanel(undefined);
  };
  const send = (change: Change) => {
    if (busy || tab === "Agent view" || staleEditor) return;
    const body =
      change.action === "start"
        ? { ...change, expectedRevision: message.revision }
        : { ...change, workId: work?.id, version: work?.version };
    submit(body, () => {
      setPanel(undefined);
      if (change.action === "edit" && change.note) setNote("");
    });
  };
  const unavailable = inboxFailure(mutation.error, "recovery_unavailable");
  const recovery =
    !work?.decisionOnly &&
    !unavailable &&
    recoveryAction(work, state.agentVersion);
  const notice =
    work && ["blocked", "attention"].includes(work.status)
      ? (deliveryNotice(lastAssignment(work), work.error, unavailable) ??
        work.error)
      : work?.error;
  const error = staleEditor
    ? "The request changed. Copy your draft, then reopen it to review the latest version."
    : refreshFailed
      ? "Couldn’t refresh private work."
      : mutation.isError && !unavailable
        ? inboxFailure(mutation.error, "conflict")
          ? "This request changed. Review the latest version."
          : inboxFailure(mutation.error, "invalid_submission")
            ? "Check the request details and try again."
            : "Couldn’t update private work. Try again."
        : undefined;
  const activeWorkers = availableAgents(state, message.projectId);
  const assigned = (
    work?.routing === "local"
      ? activeWorkers.executors
      : work?.routing === "coordinated"
        ? activeWorkers.coordinators
        : activeWorkers.direct
  ).find((item) => item.id === work?.workerId);
  const review = work?.status === "waiting" ? brief.ownerReview : undefined;
  const claimed = message.status === "claimed" && message.claimedByYou;
  const available = message.status === "open" || claimed;
  const writable = Boolean(
    work &&
    work.status !== "cancelled" &&
    (brief.inboxThread
      ? claimed && work.messageId === message.id && work.workerId
      : assigned && available),
  );
  const terminal = work?.status === "finished" || work?.status === "cancelled";
  const canStart =
    (!work || terminal) &&
    available &&
    activeWorkers.available &&
    !work?.decisionOnly;
  const prompt =
    work?.status === "waiting" || work?.status === "blocked"
      ? brief.prompt
      : undefined;
  const waiting =
    work?.status === "waiting" ||
    (work?.status === "blocked" && !!prompt && prompt.kind !== "event");
  const decisionNeeded = waiting && prompt?.kind !== "event";
  const coordinator = coordinating(work);
  const progress = work?.decisionOnly
    ? undefined
    : executionProgress(work, state.executors);
  const queued =
    work?.status === "queued" &&
    !work.assignments?.some((item) => item.status === "running");
  const blocked = Boolean(
    work && ["blocked", "attention"].includes(work.status) && !prompt,
  );
  const label = work
    ? requestStatus(work, hasApproval)
    : message.status === "done"
      ? "Completed"
      : message.status === "claimed"
        ? "Assigned"
        : "Unassigned";
  const tone = work ? requestTone(work, hasApproval) : "muted";
  const title = work
    ? work.decisionOnly
      ? review
        ? "Review the tested changes"
        : prompt?.title || "Your answer is needed"
      : hasApproval
        ? "Permission needed"
        : waiting || prompt?.kind === "event"
          ? (review ? "Review the tested changes" : prompt?.title) || label
          : coordinator?.question ||
            (!terminal &&
              brief.steps?.find((step) => step.status === "active")?.label) ||
            label
    : label;
  const description = work
    ? decisionNeeded || prompt?.kind === "event"
      ? prompt?.detail || work.question || work.summary || work.goal
      : work.result || work.summary || work.goal
    : message.status === "done"
      ? "This conversation is complete."
      : "No private work has been started for this conversation.";
  const decisionDescription =
    review?.summary ||
    work?.question ||
    prompt?.detail ||
    "Your answer stays in this private request.";
  const agents =
    work && !work.decisionOnly
      ? workAgents(work, state, device?.data?.executors)
      : [];
  const select = (id: string) => {
    setSelected(id);
    setTab("Agent view");
  };
  const checkpoint =
    work && !work.decisionOnly ? checkpointProgress(work) : undefined;
  const percent = checkpoint?.total
    ? Math.round((100 * checkpoint.completed) / checkpoint.total)
    : 0;

  useEffect(() => {
    if (assignRequest && canStart && !busy) {
      setTab("Progress");
      setOpenedAt(work?.version);
      setOpenedRevision(message.revision);
      setPanel("Assign agent");
      onAssignOpened?.();
    }
  }, [
    assignRequest,
    canStart,
    busy,
    work?.version,
    message.revision,
    onAssignOpened,
  ]);

  return (
    <section className="inbox-request" aria-label="Work progress">
      <header className="work-panel-header">
        <div className="work-panel-heading">
          <Icon icon={PanelRightIcon} size="sm" />
          <h2>Work progress</h2>
          <IconButton
            icon={XIcon}
            size="sm"
            variant="tertiary"
            aria-label="Close work progress"
            onClick={onClose}
          />
        </div>
        {!work?.decisionOnly && (
          <SegmentedControl
            className="work-panel-tabs"
            label="Work progress view"
            value={tab}
            options={tabs.map((value) => ({ value, label: value }))}
            onChange={setTab}
          />
        )}
      </header>
      <div className="work-panel-body">
        {error && !panel && (
          <p role="alert">
            {error}{" "}
            {refreshFailed && (
              <Button size="sm" onClick={refresh}>
                Try again
              </Button>
            )}
          </p>
        )}
        {tab === "Progress" && (
          <>
            <div className="work-panel-summary">
              <div className="work-panel-meta">
                <Status label={label} tone={tone} live />
                {work && !work.decisionOnly && (
                  <small>Updated {requestTime(work.updatedAt)}</small>
                )}
              </div>
              <h1>{title}</h1>
              {description &&
                description !== title &&
                !(
                  decisionNeeded &&
                  !hasApproval &&
                  description === decisionDescription
                ) &&
                description !== review?.summary &&
                description !== notice &&
                description !== work?.error && <p>{description}</p>}
              {notice && <p role="alert">{notice}</p>}
              {progress &&
                !queued &&
                !waiting &&
                !terminal &&
                progress !== description && <small>{progress}</small>}
              {checkpoint && checkpoint.total > 0 && (
                <>
                  <progress
                    value={checkpoint.completed}
                    max={checkpoint.total}
                    aria-label="Completed checkpoints"
                  />
                  <div className="work-panel-meta">
                    <small>
                      {checkpoint.completed} of {checkpoint.total} checkpoints
                    </small>
                    <small>{percent}%</small>
                  </div>
                </>
              )}
            </div>
            {(decisionNeeded ||
              hasApproval ||
              blocked ||
              queued ||
              canStart ||
              work?.decisionOnly) && (
              <div className="work-panel-action" data-tone={tone}>
                <div className="work-panel-kicker">
                  <Icon
                    icon={
                      hasApproval || prompt?.kind === "access"
                        ? ShieldCheckIcon
                        : recovery
                          ? AlertCircleIcon
                          : review
                            ? CheckCircle2Icon
                            : MessageSquareIcon
                    }
                    size="sm"
                  />
                  {hasApproval || prompt?.kind === "access"
                    ? "Permission required"
                    : review
                      ? "Review your result"
                      : decisionNeeded
                        ? "Your input needed"
                        : blocked
                          ? "Recovery required"
                          : queued
                            ? "Waiting to start"
                            : "Start coordinating work"}
                </div>
                {work && decisionNeeded && !hasApproval && (
                  <p>{decisionDescription}</p>
                )}
                {hasApproval && (
                  <p>
                    {
                      device?.data?.executors.find((item) =>
                        hasLocalApproval(work, [item]),
                      )?.approval?.description
                    }
                  </p>
                )}
                {canStart && (
                  <p>Choose an agent and provide instructions to start work.</p>
                )}
                {blocked && !decisionNeeded && (
                  <p>Review the last action before continuing work.</p>
                )}
                {queued && (
                  <p>
                    {progress ||
                      (assigned &&
                      "mode" in assigned &&
                      assigned.mode === "scheduled"
                        ? "Checks every 5 minutes"
                        : "Waiting for the assigned agent to pick up work.")}
                  </p>
                )}
                {prompt?.supersedes && !work?.decisionOnly && (
                  <PanelLink onClick={() => open("Decisions")}>
                    Replaces the prior decision
                  </PanelLink>
                )}
                {brief.draft && decisionNeeded && !work?.decisionOnly && (
                  <PanelLink onClick={() => open("Issue draft")}>
                    Review issue draft
                  </PanelLink>
                )}
                <div className="work-panel-actions">
                  {hasApproval && (
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={busy}
                      onClick={() => open("permission")}
                    >
                      Review permission
                    </Button>
                  )}
                  {review && (
                    <>
                      <Button
                        size="sm"
                        variant="primary"
                        onClick={() => open("owner-review")}
                        disabled={busy}
                      >
                        Review result
                      </Button>
                      <Button
                        size="sm"
                        onClick={() => open("owner-review")}
                        disabled={
                          busy || !writable || state.ownerReviewVersion !== 1
                        }
                      >
                        Request changes
                      </Button>
                    </>
                  )}
                  {decisionNeeded && !review && !hasApproval && (
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={!writable || busy}
                      onClick={() => open({})}
                    >
                      {prompt?.kind === "url"
                        ? "Add issue link"
                        : prompt?.options?.length
                          ? "Review options"
                          : prompt?.kind === "access"
                            ? "Review permission"
                            : "Answer privately"}
                    </Button>
                  )}
                  {recovery && (
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={!writable || busy}
                      onClick={() => send(recovery)}
                    >
                      {recovery.action === "resumeWorker"
                        ? "Continue session"
                        : "Retry work"}
                    </Button>
                  )}
                  {blocked && agents.length > 0 && (
                    <Button
                      size="sm"
                      onClick={() =>
                        select(lastAssignment(work)?.executorId || agents[0].id)
                      }
                    >
                      {lastAssignment(work)?.sessionId
                        ? "View last session"
                        : "View last action"}
                    </Button>
                  )}
                  {queued && (
                    <Button size="sm" onClick={onWorkload}>
                      Agent workload
                    </Button>
                  )}
                  {canStart && (
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={busy}
                      onClick={() => open("Assign agent")}
                    >
                      Assign agent
                    </Button>
                  )}
                  {work?.decisionOnly && (
                    <Button
                      size="sm"
                      disabled={busy}
                      onClick={() => open("Cancel work")}
                    >
                      Cancel work
                    </Button>
                  )}
                </div>
                {decisionNeeded && !review && !hasApproval && (
                  <small>Your answer stays in this private request.</small>
                )}
              </div>
            )}
            {!work?.decisionOnly && (
              <>
                {work && !terminal && !assigned && !brief.inboxThread && (
                  <p className="work-panel-muted">
                    Open Manage agents to verify access to this Inbox.
                  </p>
                )}
                {brief.hold && (
                  <p className="work-panel-item">
                    <Icon icon={ShieldCheckIcon} size="sm" />
                    {brief.hold}
                  </p>
                )}
                {agents.length > 0 && (
                  <Section
                    title="Agents"
                    action={
                      <PanelLink onClick={() => open("Agents")}>
                        View all
                      </PanelLink>
                    }
                  >
                    <AgentRows agents={agents} select={select} />
                  </Section>
                )}
                {work && <Checkpoints work={work} open={open} />}
                {work && <Evidence work={work} open={open} />}
                {work && !terminal && (
                  <form
                    className="request-note"
                    onSubmit={(event) => {
                      event.preventDefault();
                      if (note.trim() && writable)
                        send({ action: "edit", note: note.trim() });
                    }}
                  >
                    <Icon icon={MessageSquareIcon} size="sm" />
                    <input
                      aria-label="Private note"
                      placeholder="Add a private note…"
                      maxLength={2000}
                      value={note}
                      disabled={busy || !writable}
                      onChange={(event) => setNote(event.target.value)}
                    />
                    <IconButton
                      type="submit"
                      icon={ArrowUpIcon}
                      aria-label="Add private note"
                      size="sm"
                      variant="primary"
                      disabled={!note.trim() || busy || !writable}
                    />
                  </form>
                )}
                {work && !terminal && available && (
                  <PanelLink onClick={() => open("Cancel work")}>
                    Cancel work
                  </PanelLink>
                )}
              </>
            )}
          </>
        )}
        {tab === "Details" && !work?.decisionOnly && (
          <Details
            message={message}
            work={work}
            state={state}
            agents={agents}
            open={open}
            select={select}
          />
        )}
        {tab === "Agent view" && !work?.decisionOnly && (
          <AgentView
            message={message}
            work={work}
            agents={agents}
            selected={selected}
            select={select}
            open={open}
          />
        )}
      </div>
      <footer className="work-panel-footer">
        <Button
          size="sm"
          variant="secondary"
          className="work-panel-link"
          onClick={refresh}
          disabled={mutation.isPending}
        >
          <Icon icon={RefreshCwIcon} size="sm" />
          {refreshFailed ? "Retry sync" : "Synced work state"}
        </Button>
        {!work?.decisionOnly && (
          <PanelLink onClick={onWorkload}>
            <Icon icon={UsersIcon} size="sm" />
            Agent workload
          </PanelLink>
        )}
      </footer>
      {panel === "owner-review" && work && (
        <Modal
          title="Review result"
          size="wide"
          error={error}
          closeDisabled={mutation.isPending}
          onClose={close}
        >
          <div className="request-panel">
            {review ? (
              <OwnerReview
                key={review.id}
                work={work}
                review={review}
                send={send}
                disabled={
                  busy ||
                  staleEditor ||
                  !writable ||
                  state.ownerReviewVersion !== 1
                }
              />
            ) : (
              <p>This result has already changed. Reopen the latest review.</p>
            )}
          </div>
        </Modal>
      )}
      {panel === "permission" && work && !work.decisionOnly && (
        <Modal title="Review permission" onClose={close}>
          <div className="request-panel">
            {hasApproval ? (
              <AgentApprovals work={work} />
            ) : (
              <p>There are no remaining permissions to review.</p>
            )}
          </div>
        </Modal>
      )}
      {panel && panel !== "owner-review" && panel !== "permission" && (
        <RequestPanel
          key={typeof panel === "string" ? panel : "answer"}
          panel={panel}
          state={state}
          message={message}
          messages={messages}
          busy={busy || staleEditor}
          staleEditor={staleEditor}
          writable={writable}
          agent={tab === "Agent view"}
          error={error}
          refreshFailed={refreshFailed}
          refresh={refresh}
          send={send}
          source={(id) => {
            close();
            source(id);
          }}
          close={close}
          open={open}
        />
      )}
    </section>
  );
}
