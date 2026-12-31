import {
  operations,
  providerNames,
  type Provider,
  type Operation,
} from "../platform/agent-operations.js";
export {
  type Provider,
  type Operation,
  operations,
  providerNames,
} from "../platform/agent-operations.js";
export const executionLimit =
  "Only the selected agents may work in their approved project folders. A reply cannot grant more access or authorize publishing, merging or external messages.";

export interface Worker {
  id: string;
  name: string;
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
    available: direct.length + executors.length + coordinators.length > 0,
  };
}

export type Recipients = ReturnType<typeof availableAgents>;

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
      (coordinator.mode !== "bridge" || coordinator.online === true) &&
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

interface AssignmentChoice {
  id: string;
  group: "Agents" | "Local agents" | "Coordinators";
  label: string;
  route: ReturnType<typeof resolveRoute>;
}

export function assignmentChoices(agents: Recipients): AssignmentChoice[] {
  const choices: AssignmentChoice[] = [];
  const add = (
    group: AssignmentChoice["group"],
    selection: string,
    label: string,
    executorIds: string[] = [],
    operation = "",
  ) => {
    const route = resolveRoute(agents, selection, executorIds, operation);
    if (route.ready) {
      choices.push({
        id: [selection, ...executorIds, operation].filter(Boolean).join("/"),
        group,
        label,
        route,
      });
    }
  };

  for (const agent of agents.direct) {
    add(
      "Agents",
      agent.id,
      `${agent.name} · ${agent.mode === "scheduled" ? "Every 5 minutes" : "Instant"}`,
    );
  }

  for (const executor of agents.executors) {
    for (const operation of executor.operations) {
      add(
        "Local agents",
        "local/" + executor.id,
        [
          executor.name,
          providerNames[executor.provider],
          operations[operation],
          executor.environmentName,
          executor.online ? "Online" : "Offline",
        ]
          .filter(Boolean)
          .join(" · "),
        [],
        operation,
      );
    }
  }

  for (const coordinator of agents.coordinators) {
    const selection = "coordinated/" + coordinator.id;
    const base = resolveRoute(agents, selection, [], "");
    if (!base.scoped) {
      for (const primary of agents.executors) {
        if (
          !primary.operations.includes("investigate") &&
          !primary.operations.includes("test")
        )
          continue;
        for (const reviewer of agents.executors) {
          if (
            (reviewer.agentId ?? reviewer.id) ===
              (primary.agentId ?? primary.id) ||
            !reviewer.operations.includes("review")
          )
            continue;
          add(
            "Coordinators",
            selection,
            `${coordinator.name} · ${primary.name} · Review by ${reviewer.name}`,
            [primary.id, reviewer.id],
          );
        }
      }
      continue;
    }

    for (const primary of base.eligible) {
      const selected = resolveRoute(agents, selection, [primary.id], "");
      for (const operation of selected.choices) {
        const label = [
          coordinator.name,
          primary.name,
          operations[operation],
        ].join(" · ");
        if (operation !== "implement") {
          add("Coordinators", selection, label, [primary.id], operation);
          continue;
        }
        if (agents.ownerReview) {
          add(
            "Coordinators",
            selection,
            label + " · Owner review",
            [primary.id, "owner"],
            operation,
          );
        }
        for (const reviewer of selected.reviewers) {
          add(
            "Coordinators",
            selection,
            label + " · Review by " + reviewer.name,
            [primary.id, reviewer.id],
            operation,
          );
        }
      }
    }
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
