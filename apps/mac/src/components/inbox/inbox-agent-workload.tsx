import {
  BotIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloudIcon,
  MonitorIcon,
  PanelRightCloseIcon,
  RefreshCwIcon,
  UsersIcon,
} from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { Button } from "../ui/button.js";
import { EmptyState } from "../ui/empty-state.js";
import { Icon } from "../ui/icon.js";
import { IconButton } from "../ui/icon-button.js";
import {
  assignmentLabel,
  assignmentStatus,
  type Assignment,
  type Executor,
  type Worker,
} from "./inbox-routing.js";
import { useLocalAgents } from "./inbox-local.js";
import { hasLocalApproval, requestStatus, workGroup } from "./inbox-request.js";
import type { Work, Workers } from "./inbox-work.js";
import type { InboxMessage } from "./use-inbox.js";
import "./inbox-agent-workload.css";

type Tone = "active" | "attention" | "error" | "done" | "neutral";
interface Status {
  label: string;
  tone: Tone;
  rank: number;
}
interface WorkloadJob {
  messageId: string;
  title: string;
  description: string;
  location?: string;
  status: Status;
  open: boolean;
}
interface WorkloadAgent {
  id: string;
  name: string;
  locations: Set<string>;
  kinds: Set<NonNullable<Executor["kind"]>>;
  availability: Status[];
  jobs: Map<string, WorkloadJob>;
}
const statuses = {
  running: { label: "Running", tone: "active", rank: 7 },
  coordinating: { label: "Coordinating", tone: "active", rank: 7 },
  queued: { label: "Queued", tone: "neutral", rank: 3 },
  waiting: { label: "Waiting", tone: "attention", rank: 5 },
  blocked: { label: "Blocked", tone: "error", rank: 6 },
  offline: { label: "Offline", tone: "neutral", rank: 4 },
  disabled: { label: "Disabled", tone: "neutral", rank: 4 },
  attention: { label: "Needs attention", tone: "attention", rank: 8 },
  unavailable: { label: "Unavailable", tone: "neutral", rank: 2 },
  available: { label: "Available", tone: "done", rank: 1 },
  finished: { label: "Done", tone: "done", rank: 0 },
  cancelled: { label: "Cancelled", tone: "neutral", rank: 0 },
} satisfies Record<string, Status>;

function workerLocation(worker?: Worker) {
  if (!worker) return;
  if (worker.mode === "bridge") return "Local Mac";
  if (worker.mode === "scheduled") return "Scheduled";
  return "Webhook";
}

function executorLocation(item?: Executor | Assignment) {
  return (
    item?.environmentName ||
    (item?.kind === "cloud"
      ? "Cloud"
      : item?.kind === "local"
        ? "Local"
        : undefined)
  );
}

function workerAvailability(worker: Worker) {
  if (worker.status === "paused") return statuses.disabled;
  if (worker.status === "attention") return statuses.attention;
  if (worker.status !== "verified" || worker.testPending)
    return statuses.unavailable;
  if (worker.mode === "bridge" && worker.online !== true)
    return statuses.offline;
  return statuses.available;
}

function executorAvailability(executor: Executor) {
  if (executor.status === "paused") return statuses.disabled;
  return executor.online ? statuses.available : statuses.offline;
}

function workStatus(work: Work, approval: boolean): Status {
  const label = requestStatus(work, approval);
  if (work.status === "finished") return statuses.finished;
  if (work.status === "cancelled") return statuses.cancelled;
  if (approval) return { ...statuses.attention, label };
  if (work.status === "attention") return { ...statuses.attention, label };
  if (work.status === "blocked")
    return {
      ...(workGroup(work, approval) === "Working"
        ? statuses.waiting
        : statuses.blocked),
      label,
    };
  if (work.status === "waiting" || label === "Waiting for coordinator")
    return { ...statuses.waiting, label };
  if (label === "In progress")
    return work.routing === "coordinated"
      ? statuses.coordinating
      : statuses.running;
  return { ...statuses.queued, label };
}

function jobStatus(
  work: Work,
  item: Assignment,
  approval: boolean,
  executor?: Executor,
): Status {
  if (approval) return { ...statuses.attention, label: "Permission needed" };
  switch (item.status) {
    case "running":
      return statuses.running;
    case "waiting":
      return {
        ...statuses.waiting,
        label: assignmentStatus(work, item.status),
      };
    case "queued":
      if (executor?.status === "paused") return statuses.disabled;
      if (executor && !executor.online) return statuses.offline;
      return statuses.queued;
    case "blocked":
      return statuses.blocked;
    case "failed":
      return {
        ...statuses.blocked,
        label: item.canResume ? "Interrupted" : "Failed",
      };
    case "finished":
      return statuses.finished;
    case "cancelled":
      return statuses.cancelled;
  }
}

function uniqueRequests(requests: Work[]) {
  const latest = new Map<string, Work>();
  for (const work of requests) {
    const previous = latest.get(work.messageId);
    if (
      !previous ||
      (work.id === previous.id
        ? work.version > previous.version
        : work.updatedAt > previous.updatedAt) ||
      (work.updatedAt === previous.updatedAt &&
        work.version === previous.version &&
        work.decisionOnly)
    )
      latest.set(work.messageId, work);
  }
  return Array.from(latest.values());
}

function agentStatus(agent: WorkloadAgent): Status {
  const initial = agent.availability.includes(statuses.available)
    ? statuses.available
    : agent.availability.reduce(
        (best, status) => (status.rank > best.rank ? status : best),
        agent.availability[0] ?? statuses.unavailable,
      );
  const active = Array.from(agent.jobs.values()).filter((job) => job.open);
  const current = active.reduce(
    (best, job) => (job.status.rank > best.rank ? job.status : best),
    initial,
  );
  return current.rank === statuses.waiting.rank ? statuses.waiting : current;
}

export function buildAgentWorkload(
  state: Workers,
  localExecutors?: Parameters<typeof hasLocalApproval>[1],
  messages: InboxMessage[] = [],
) {
  const requests = uniqueRequests(state.requests ?? []).map((work) => ({
    work,
    approval: hasLocalApproval(work, localExecutors),
  }));
  const agents = new Map<string, WorkloadAgent>();
  const workers = new Map(
    [...state.workers, ...(state.coordinators ?? [])].map((worker) => [
      worker.id,
      worker,
    ]),
  );
  const executors = new Map(
    (state.executors ?? []).map((executor) => [executor.id, executor]),
  );

  function register(
    id: string,
    name: string,
    location?: string,
    kind?: Executor["kind"],
  ) {
    let agent = agents.get(id);
    if (!agent) {
      agent = {
        id,
        name,
        locations: new Set(),
        kinds: new Set(),
        availability: [],
        jobs: new Map(),
      };
      agents.set(id, agent);
    }
    if (location) agent.locations.add(location);
    if (kind) agent.kinds.add(kind);
    return agent;
  }

  function registerWorker(id: string, name: string) {
    const worker = workers.get(id);
    return register(
      "worker/" + id,
      worker?.name || name,
      workerLocation(worker),
      worker?.mode === "bridge" ? "local" : undefined,
    );
  }

  function registerExecutor(id: string, name: string, assignment?: Assignment) {
    const executor = executors.get(id);
    return register(
      "executor/" + (assignment?.agentId ?? executor?.agentId ?? id),
      executor?.name || name,
      executorLocation(assignment) || executorLocation(executor),
      assignment?.kind ?? executor?.kind,
    );
  }

  for (const worker of workers.values()) {
    registerWorker(worker.id, worker.name).availability.push(
      workerAvailability(worker),
    );
  }
  for (const executor of executors.values()) {
    registerExecutor(executor.id, executor.name).availability.push(
      executorAvailability(executor),
    );
  }

  function addJob(agent: WorkloadAgent, job: WorkloadJob) {
    const existing = agent.jobs.get(job.messageId);
    if (!existing || job.status.rank > existing.status.rank)
      agent.jobs.set(job.messageId, job);
  }

  for (const { work, approval } of requests) {
    if (work.decisionOnly || workGroup(work, approval) === "Done") continue;
    const current = new Map<string, Assignment>();
    for (const assignment of work.assignments ?? []) {
      const previous = current.get(assignment.executorId);
      if (
        previous?.status !== "waiting" &&
        (previous?.status !== "running" || assignment.status === "waiting")
      )
        current.set(assignment.executorId, assignment);
    }
    const assignmentRows = Array.from(current.values());

    if (work.routing !== "local" || !assignmentRows.length) {
      const agent =
        work.routing === "local"
          ? registerExecutor(work.workerId, work.workerName)
          : registerWorker(work.workerId, work.workerName);
      addJob(agent, {
        messageId: work.messageId,
        title: work.title,
        description:
          work.brief?.steps?.find((step) => step.status === "active")?.label ||
          (work.routing === "coordinated"
            ? "Coordinate work"
            : "Assigned work"),
        location:
          workerLocation(workers.get(work.workerId)) ||
          executorLocation(executors.get(work.workerId)),
        status: workStatus(work, approval),
        open: true,
      });
    }

    for (const assignment of assignmentRows) {
      const agent = registerExecutor(
        assignment.executorId,
        assignment.name,
        assignment,
      );
      const step = work.brief?.steps?.find(
        (item) =>
          assignment.stepIds?.includes(item.id) && item.status === "active",
      );
      addJob(agent, {
        messageId: work.messageId,
        title: work.title,
        description:
          work.brief?.generalWorkVersion === 2
            ? assignment.summary || work.goal
            : step?.label || assignmentLabel(assignment.operation),
        location:
          executorLocation(assignment) ||
          executorLocation(executors.get(assignment.executorId)),
        status: jobStatus(
          work,
          assignment,
          hasLocalApproval(
            { ...work, assignments: [assignment] },
            localExecutors,
          ),
          executors.get(assignment.executorId),
        ),
        open: !["finished", "cancelled"].includes(assignment.status),
      });
    }
  }

  const requestIds = new Set(requests.map(({ work }) => work.messageId));
  const messaging = messages.filter(
    (message) =>
      message.status === "claimed" &&
      message.assignedAgentName &&
      !requestIds.has(message.id),
  );
  for (const message of messaging) {
    const name = message.assignedAgentName!;
    const matching = Array.from(agents.values()).filter(
      (agent) => agent.name === name,
    );
    const agent =
      matching.length === 1
        ? matching[0]
        : register(
            "connection/" + name + "/" + (message.claimedByName ?? ""),
            name,
          );
    addJob(agent, {
      messageId: message.id,
      title: message.title,
      description: "Assigned conversation",
      status: { ...statuses.queued, label: "Assigned" },
      open: true,
    });
  }

  const roster = Array.from(agents.values(), (agent) => {
    const jobs = Array.from(agent.jobs.values()).sort(
      (a, b) => b.status.rank - a.status.rank,
    );
    return {
      id: agent.id,
      name: agent.name,
      location: Array.from(agent.locations).join(" · "),
      kind: agent.kinds.size === 1 ? Array.from(agent.kinds)[0] : undefined,
      status: agentStatus(agent),
      open: jobs.filter((job) => job.open).length,
      jobs,
    };
  }).sort(
    (a, b) => b.status.rank - a.status.rank || a.name.localeCompare(b.name),
  );

  return {
    working:
      requests.filter(
        ({ work, approval }) => workGroup(work, approval) === "Working",
      ).length + messaging.length,
    needsYou: requests.filter(
      ({ work, approval }) => workGroup(work, approval) === "Needs you",
    ).length,
    roster,
  };
}

function AgentStatus({ status }: { status: Status }) {
  return (
    <span className="inbox-workload-status" data-tone={status.tone}>
      <span className="inbox-workload-dot" aria-hidden="true" />
      {status.label}
    </span>
  );
}

interface Props {
  state?: Workers;
  messages?: InboxMessage[];
  selectedMessageId?: string;
  onSelect: (messageId: string) => void;
  onClose: () => void;
  onSelectedWork: () => void;
  refreshFailed?: boolean;
  onRefresh: () => void;
  actions?: ReactNode;
}

export function InboxAgentWorkload({
  state,
  messages,
  selectedMessageId,
  onSelect,
  onClose,
  onSelectedWork,
  refreshFailed,
  onRefresh,
  actions,
}: Props) {
  const local = useLocalAgents();
  const executors = local?.data?.executors;
  const workload = useMemo(
    () => state && buildAgentWorkload(state, executors, messages),
    [state, executors, messages],
  );
  const roster = workload?.roster ?? [];
  const [expanded, setExpanded] = useState<string | null | undefined>(
    undefined,
  );
  const selectedAgent =
    roster.find(
      (agent) =>
        agent.id.startsWith("executor/") &&
        agent.jobs.some(
          (job) => job.messageId === selectedMessageId && job.open,
        ),
    ) ??
    roster.find((agent) =>
      agent.jobs.some((job) => job.messageId === selectedMessageId),
    );
  const expandedId =
    expanded === undefined
      ? (selectedAgent?.id ?? roster.find((agent) => agent.jobs.length > 0)?.id)
      : expanded;
  return (
    <aside className="inbox-agent-workload" aria-label="Agent workload">
      <header className="inbox-workload-header">
        <h2>
          <Icon icon={UsersIcon} />
          Agent workload
        </h2>
        <div className="inbox-workload-actions">
          <IconButton
            icon={ChevronLeftIcon}
            size="sm"
            variant="tertiary"
            aria-label="Selected work"
            title="Selected work"
            onClick={onSelectedWork}
          />
          <IconButton
            icon={PanelRightCloseIcon}
            size="sm"
            variant="tertiary"
            aria-label="Close panel"
            title="Close panel"
            onClick={onClose}
          />
        </div>
      </header>
      <div className="inbox-workload-scroll">
        {refreshFailed && (
          <div className="inbox-workload-error" role="alert">
            <span>Couldn’t refresh the agent workload.</span>
            <Button size="sm" onClick={onRefresh}>
              Try again
            </Button>
          </div>
        )}
        {workload && (
          <>
            <div className="inbox-workload-overview">
              <div>
                <strong>{workload.working}</strong>
                <span>Working &amp; waiting</span>
              </div>
              <div>
                <strong>{workload.needsYou}</strong>
                <span>Need your input</span>
              </div>
            </div>
            <div className="inbox-workload-heading">
              <h3>Agent workload</h3>
              <span>
                {roster.length} {roster.length === 1 ? "agent" : "agents"}
              </span>
            </div>
          </>
        )}
        {!workload ? (
          !refreshFailed && (
            <EmptyState
              size="compact"
              title="Loading agent workload…"
              announce
            />
          )
        ) : roster.length ? (
          <ul className="inbox-workload-list">
            {roster.map((agent) => {
              const open = agent.id === expandedId;
              return (
                <li key={agent.id} className="inbox-workload-agent">
                  <Button
                    className="inbox-workload-toggle"
                    variant="secondary"
                    aria-expanded={open}
                    onClick={() => setExpanded(open ? null : agent.id)}
                  >
                    <span className="inbox-workload-avatar">
                      <Icon icon={BotIcon} />
                    </span>
                    <span className="inbox-workload-agent-name">
                      <strong title={agent.name}>{agent.name}</strong>
                      {agent.location && (
                        <small title={agent.location}>
                          {agent.kind && (
                            <Icon
                              icon={
                                agent.kind === "cloud" ? CloudIcon : MonitorIcon
                              }
                              size="sm"
                            />
                          )}
                          <span>{agent.location}</span>
                        </small>
                      )}
                    </span>
                    <AgentStatus status={agent.status} />
                    <span className="inbox-workload-count">
                      {agent.open} open
                    </span>
                    <Icon
                      icon={open ? ChevronDownIcon : ChevronRightIcon}
                      size="sm"
                    />
                  </Button>
                  {open &&
                    (agent.jobs.length ? (
                      <ul className="inbox-workload-jobs">
                        {agent.jobs.map((job) => (
                          <li key={job.messageId}>
                            <Button
                              className="inbox-workload-job"
                              variant="secondary"
                              onClick={() => onSelect(job.messageId)}
                            >
                              <span className="inbox-workload-job-heading">
                                <strong>{job.title}</strong>
                                <Icon icon={ChevronRightIcon} size="sm" />
                              </span>
                              <span className="inbox-workload-job-context">
                                {[job.description, job.location]
                                  .filter(Boolean)
                                  .join(" · ")}
                              </span>
                              <AgentStatus status={job.status} />
                            </Button>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="inbox-workload-no-jobs">
                        {agent.status.label === "Available"
                          ? "Available for new work"
                          : "No assigned work"}
                      </p>
                    ))}
                </li>
              );
            })}
          </ul>
        ) : (
          <EmptyState
            size="compact"
            title="No agents connected"
            description="Connect an agent to see its workload."
          />
        )}
      </div>
      {actions && <div className="inbox-workload-management">{actions}</div>}
      <footer className="inbox-workload-footer">
        <Button
          size="sm"
          variant="secondary"
          onClick={onRefresh}
          disabled={!workload && !refreshFailed}
        >
          <Icon icon={RefreshCwIcon} size="sm" />
          {refreshFailed
            ? "Retry refresh"
            : workload
              ? "Synced work state"
              : "Loading work state"}
        </Button>
        <Button size="sm" variant="secondary" onClick={onSelectedWork}>
          <Icon icon={ChevronLeftIcon} size="sm" />
          Selected work
        </Button>
      </footer>
    </aside>
  );
}
