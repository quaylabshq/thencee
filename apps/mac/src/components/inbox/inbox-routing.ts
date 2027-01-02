import {
  operations,
  type Provider,
  type Operation,
} from "../platform/agent-operations.js";
export {
  type Provider,
  type Operation,
  operations,
  providerNames,
} from "../platform/agent-operations.js";

export interface Worker {
  id: string;
  name: string;
  connectionId?: string;
  online?: boolean;
  mode: "webhook" | "scheduled" | "bridge";
  status: "pending" | "verified" | "paused" | "attention";
  projectId?: string | null;
  testPending?: boolean;
  role?: "coordinator" | "direct";
  destinations?: ("local" | "cloud")[];
}

interface EnvironmentInfo {
  agentId?: string;
  environmentId?: string;
  kind?: "cloud" | "local";
  environmentName?: string;
}

export interface Executor extends EnvironmentInfo {
  id: string;
  projectId: string;
  name: string;
  provider: Provider;
  operations: Operation[];
  generalWork?: boolean;
  generalWorkVersion?: number;
  status: "verified" | "paused";
  online: boolean;
  lastSeenAt?: string;
}

export interface Assignment extends EnvironmentInfo {
  id: string;
  executorId: string;
  name: string;
  provider: Provider | "mcp";
  operation: Operation | "task";
  status:
    | "queued"
    | "running"
    | "waiting"
    | "blocked"
    | "finished"
    | "failed"
    | "cancelled";
  stepIds: string[];
  sessionId?: string;
  queueReason?: string;
  retryBlocked?: boolean;
  canResume?: boolean;
  snapshot?: string;
  stepEvidence?: { id: string; evidence?: string; revision?: string }[];
  summary?: string;
  evidence?: string;
  result?: string;
  verdict?: string;
  question?: string;
  error?: string;
  attemptHistory?: { fence: number; startedAt: string; outcome?: string }[];
  version: number;
}

export interface RequestRouting {
  status: string;
  brief?: { generalWorkVersion?: number };
  routing?: "coordinated" | "local";
  executorIds?: string[];
  assignments?: Assignment[];
}

export function lastAssignment(work?: RequestRouting) {
  const items = work?.assignments;
  return items?.[items.length - 1];
}

export function recoveryAction(work?: RequestRouting, agentVersion?: number) {
  if (!work || !["blocked", "attention"].includes(work.status)) return;
  if (
    work.assignments?.some((item) =>
      ["queued", "running", "waiting"].includes(item.status),
    )
  )
    return;
  const delivery = lastAssignment(work);
  if (delivery?.canResume === true && delivery.id && agentVersion === 1)
    return { action: "resumeWorker", assignmentId: delivery.id } as const;
  if (!delivery?.retryBlocked) return { action: "retry" } as const;
}

export function deliveryNotice(
  item?: Assignment,
  error?: string | null,
  unavailable = false,
) {
  if (
    !unavailable &&
    (!item?.retryBlocked || !["blocked", "failed"].includes(item.status))
  )
    return;
  const reason = error?.trim() || item?.error?.trim() || item?.summary?.trim();
  if (
    reason &&
    reason !==
      "The session stopped reporting. Check its last action before retrying." &&
    reason !==
      "Delivery was interrupted. Check the original session and its changes before retrying."
  )
    return reason;
  if (!unavailable && item?.canResume)
    return "Delivery was interrupted. Check the last action in Agents before continuing the session.";
  return "Delivery was interrupted. Check the worker’s last action before starting a new request.";
}

export interface AgentDirectory {
  ownerReviewVersion?: number;
  generalWorkVersion?: number;
  agentVersion?: number;
  workers: Worker[];
  orchestrationVersion?: number;
  coordinators?: Worker[];
  executors?: Executor[];
}

const assignmentLabels = {
  queued: "Pending",
  running: "Working",
  waiting: "Waiting for you",
  blocked: "Blocked",
  finished: "Finished",
  failed: "Failed",
  cancelled: "Cancelled",
};

export function assignmentStatus(
  work: RequestRouting,
  status: Assignment["status"],
) {
  if (
    status === "waiting" &&
    work.routing === "coordinated" &&
    work.status !== "waiting"
  )
    return "Waiting for coordinator";
  return assignmentLabels[status];
}

export function availableAgents(
  directory: AgentDirectory,
  projectId?: string | null,
) {
  const verified = (worker: Worker) =>
    worker.status === "verified" && !worker.testPending;
  const direct = directory.workers.filter(
    (worker) => worker.role !== "coordinator" && verified(worker),
  );
  const enabled = projectId && directory.orchestrationVersion === 1;
  const executors = enabled
    ? (directory.executors ?? []).filter(
        (item) =>
          item.projectId === projectId &&
          item.status === "verified" &&
          item.kind !== "cloud" &&
          item.operations.length > 0,
      )
    : [];
  const coordinators = enabled
    ? (directory.coordinators ?? []).filter(
        (item) =>
          item.projectId === projectId &&
          item.role === "coordinator" &&
          verified(item),
      )
    : [];
  return {
    direct,
    executors,
    coordinators,
    ownerReview:
      directory.agentVersion === 1 && directory.ownerReviewVersion === 1,
    generalWorkVersion: directory.generalWorkVersion,
    available:
      direct.length > 0 ||
      (directory.generalWorkVersion === 2
        ? executors.some((item) => item.generalWorkVersion === 2) ||
          coordinators.some(coordinatorAvailable)
        : executors.length + coordinators.length > 0),
  };
}

export type Recipients = ReturnType<typeof availableAgents>;

function coordinatorAvailable(worker: Worker) {
  return worker.mode !== "bridge" || worker.online === true;
}

export function resolveRoute(
  recipients: Recipients,
  selected: string,
  executorIds: string[],
  operation: string,
) {
  const direct = recipients.direct.find((item) => item.id === selected);
  const coordinator = recipients.coordinators.find(
    (item) => "coordinated/" + item.id === selected,
  );
  const local = recipients.executors.find(
    (item) => "local/" + item.id === selected,
  );
  const ownerReview =
    !!coordinator?.destinations &&
    recipients.ownerReview &&
    operation === "implement" &&
    executorIds.length === 2 &&
    executorIds[1] === "owner";
  const targets = ownerReview ? executorIds.slice(0, 1) : executorIds;
  const permitted = recipients.executors.filter((item) =>
    targets.includes(item.id),
  );
  const independent = permitted.some(
    (reviewer) =>
      reviewer.operations.includes("review") &&
      permitted.some(
        (agent) =>
          (agent.agentId ?? agent.id) !== (reviewer.agentId ?? reviewer.id) &&
          (agent.operations.includes("investigate") ||
            agent.operations.includes("test")),
      ),
  );
  const scoped = !!coordinator?.destinations;
  const eligible = recipients.executors.filter(
    (item) =>
      !scoped || coordinator?.destinations?.includes(item.kind ?? "local"),
  );
  const primary = eligible.find((item) => item.id === executorIds[0]);
  const choices =
    primary?.operations.filter(
      (op) =>
        op !== "correct" &&
        (op !== "implement" ||
          (primary.kind !== "cloud" &&
            primary.operations.includes("test") &&
            primary.operations.includes("investigate") &&
            primary.operations.includes("correct"))),
    ) ?? [];
  const reviewers = eligible.filter(
    (item) =>
      item.kind !== "cloud" &&
      item.provider !== primary?.provider &&
      (item.agentId ?? item.id) !== (primary?.agentId ?? primary?.id) &&
      item.operations.includes("review"),
  );
  const scopedReady =
    choices.some((op) => op === operation) &&
    (operation === "implement"
      ? ownerReview ||
        (executorIds.length === 2 &&
          reviewers.some((item) => item.id === executorIds[1]))
      : executorIds.length === 1);
  const ready =
    !!direct ||
    (!!coordinator &&
      coordinatorAvailable(coordinator) &&
      (scoped ? scopedReady : independent) &&
      permitted.length === targets.length &&
      permitted.length <= 16) ||
    !!local?.operations.some((value) => value === operation);
  const workerId = (direct ?? coordinator ?? local)?.id;
  const details = coordinator
    ? {
        routing: "coordinated",
        executorIds: targets,
        ...(ownerReview && { ownerReview: true }),
        orchestrationVersion: 1,
        ...(scoped && { operation, agentVersion: 1 }),
      }
    : local
      ? {
          routing: "local",
          executorIds: [local.id],
          operation,
          orchestrationVersion: 1,
        }
      : undefined;
  return {
    workerId,
    ready,
    coordinator,
    local,
    details,
    scoped,
    eligible,
    primary,
    choices,
    reviewers,
  };
}

interface AssignmentRoute {
  workerId?: string;
  ready: boolean;
  details?: {
    routing: string;
    orchestrationVersion: number;
    generalWorkVersion?: number;
    executorIds?: string[];
    operation?: string;
    agentVersion?: number;
    ownerReview?: boolean;
  };
}

function generalWorkRoute(
  workerId: string,
  routing: "local" | "coordinated",
): AssignmentRoute {
  return {
    workerId,
    ready: true,
    details: { routing, orchestrationVersion: 1, generalWorkVersion: 2 },
  };
}

interface AssignmentChoice {
  id: string;
  group: "Agents" | "Local agents" | "Coordinators";
  label: string;
  connectionId?: string;
  route: AssignmentRoute;
}

export function assignmentChoices(agents: Recipients): AssignmentChoice[] {
  const choices: AssignmentChoice[] = [];
  const add = (
    group: AssignmentChoice["group"],
    id: string,
    label: string,
    route: AssignmentChoice["route"],
    connectionId?: string,
  ) => {
    if (route.ready) choices.push({ id, group, label, route, connectionId });
  };
  const preferred: Operation[] = [
    "implement",
    "correct",
    "test",
    "investigate",
    "review",
  ];
  for (const agent of agents.direct) {
    add(
      "Agents",
      agent.id,
      agent.name,
      resolveRoute(agents, agent.id, [], ""),
      agent.connectionId,
    );
  }
  for (const executor of agents.executors) {
    const id = "local/" + executor.id;
    const environment = executor.environmentName;
    const label =
      environment &&
      !executor.name.toLowerCase().includes(environment.toLowerCase())
        ? executor.name + " · " + environment
        : executor.name;
    if (agents.generalWorkVersion === 2) {
      if (executor.generalWorkVersion === 2)
        add("Local agents", id, label, generalWorkRoute(executor.id, "local"));
      continue;
    }
    const operation = preferred.find((op) => executor.operations.includes(op));
    const route = resolveRoute(agents, id, [], operation ?? "");
    if (
      agents.generalWorkVersion === 1 &&
      executor.generalWork &&
      route.details
    ) {
      route.details = { ...route.details, operation: "task" };
    }
    add("Local agents", id, label, route);
  }
  for (const coordinator of agents.coordinators) {
    const id = "coordinated/" + coordinator.id;
    if (agents.generalWorkVersion === 2) {
      if (coordinatorAvailable(coordinator))
        add(
          "Coordinators",
          id,
          coordinator.name,
          generalWorkRoute(coordinator.id, "coordinated"),
          coordinator.connectionId,
        );
      continue;
    }
    const base = resolveRoute(agents, id, [], "");
    const route = preferred
      .flatMap((operation) =>
        base.eligible.flatMap((primary) => {
          const selected = resolveRoute(agents, id, [primary.id], operation);
          if (!base.scoped)
            return base.eligible.map((reviewer) =>
              resolveRoute(agents, id, [primary.id, reviewer.id], ""),
            );
          if (operation !== "implement") return [selected];
          return [
            ...selected.reviewers.map((reviewer) =>
              resolveRoute(agents, id, [primary.id, reviewer.id], operation),
            ),
            ...(agents.ownerReview
              ? [resolveRoute(agents, id, [primary.id, "owner"], operation)]
              : []),
          ];
        }),
      )
      .find((candidate) => candidate.ready);
    if (route)
      add(
        "Coordinators",
        id,
        coordinator.name,
        route,
        coordinator.connectionId,
      );
  }
  return choices;
}

export function assignmentLabel(operation: Assignment["operation"]) {
  return operation === "task" ? "Task" : operations[operation];
}

export function agentRows(work: RequestRouting, agents?: Executor[]) {
  const current = new Map<string, Assignment>();
  for (const assignment of work.assignments ?? []) {
    const previous = current.get(assignment.executorId);
    if (
      previous?.status !== "waiting" &&
      (previous?.status !== "running" || assignment.status === "waiting")
    )
      current.set(assignment.executorId, assignment);
  }
  const ids = new Set([...(work.executorIds ?? []), ...current.keys()]);
  return Array.from(ids, (id) => {
    const assignment = current.get(id);
    const agent = agents?.find((item) => item.id === id);
    const status =
      assignment && assignment.status !== "queued"
        ? assignmentStatus(work, assignment.status)
        : agent?.status === "paused"
          ? "Disabled"
          : agent && !agent.online
            ? "Offline"
            : assignment
              ? "Pending"
              : agent
                ? "Available"
                : "Unavailable";
    return {
      id,
      name: assignment?.name || agent?.name || "Former agent",
      role: assignment
        ? assignmentLabel(assignment.operation)
        : agent?.operations.length === 1
          ? operations[agent.operations[0]]
          : "Executor",
      status,
      review: assignment
        ? assignment.operation === "review"
        : agent?.operations.length === 1 && agent.operations[0] === "review",
    };
  });
}

export function executionProgress(
  work: RequestRouting | null | undefined,
  agents?: Executor[],
) {
  if (work?.assignments?.some((item) => item.status === "waiting")) return;
  const active = work?.assignments?.find(
    (item) => item.status === "running" || item.status === "queued",
  );
  if (!active) return;
  const agent = agents?.find((item) => item.id === active.executorId);
  if (active.status === "running" && active.operation === "task")
    return active.name + " is working.";
  if (active.status === "running")
    return (
      active.name +
      " is working on " +
      assignmentLabel(active.operation).toLowerCase() +
      "."
    );
  if (agent?.status === "paused")
    return active.name + " is disabled. Check the agent on its device.";
  if (agent && !agent.online)
    return (
      active.name + " is offline. Work will start when its device reconnects."
    );
  return (
    active.queueReason ||
    "Waiting for " + active.name + " to pick up the assignment."
  );
}

export function stepAttribution(
  work: RequestRouting | null | undefined,
  step: { id: string; agentName?: string; evidence?: string; status: string },
) {
  const active = work?.assignments?.find(
    (item) =>
      ["queued", "running", "waiting", "blocked"].includes(item.status) &&
      item.stepIds?.includes(step.id),
  );
  if (work && active)
    return active.name + " · " + assignmentStatus(work, active.status);
  if (step.agentName)
    return (
      step.agentName +
      " · " +
      (step.status === "done" && step.evidence ? "Evidence saved" : step.status)
    );
}
