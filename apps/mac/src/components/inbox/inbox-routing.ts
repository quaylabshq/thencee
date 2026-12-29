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
  allowWorktree?: boolean;
}

export interface Assignment extends EnvironmentInfo {
  id: string;
  executorId: string;
  name: string;
  provider: Provider;
  operation: Operation;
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
  phase?: "claimed" | "preparing" | "sending" | "accepted" | "working";
  assignedAt?: string;
  claimedAt?: string;
  preparingAt?: string;
  sendingAt?: string;
  acceptedAt?: string;
  workingAt?: string;
  isolated?: boolean;
  retryBlocked?: boolean;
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
  routing?: "coordinated" | "local";
  executorIds?: string[];
  assignments?: Assignment[];
}

export interface AgentDirectory {
  dispatchVersion?: number;
  ownerReviewVersion?: number;
  agentVersion?: number;
  workers: Worker[];
  orchestrationVersion?: number;
  coordinators?: Worker[];
  executors?: Executor[];
}

export const assignmentStatus = {
  queued: "Pending",
  running: "Working",
  waiting: "Waiting for you",
  blocked: "Blocked",
  finished: "Finished",
  failed: "Failed",
  cancelled: "Cancelled",
};

export function assignmentLabel(item: Assignment) {
  if (item.status !== "running" || !item.phase)
    return assignmentStatus[item.status];
  return {
    claimed: "Claimed",
    preparing: "Preparing workspace",
    sending: "Waiting for prompt acceptance",
    accepted: "Prompt accepted",
    working: "Working",
  }[item.phase];
}

export function currentDelivery(work?: RequestRouting | null) {
  const rows = work?.assignments ?? [];
  return (
    rows.find((row) => row.status === "waiting") ??
    rows.find((row) => row.status === "running") ??
    rows.find((row) => row.status === "queued") ??
    rows[rows.length - 1]
  );
}

export function handoffSteps(item: Assignment) {
  const operation = {
    investigate: "Investigating",
    implement: "Implementing",
    test: "Testing",
    review: "Reviewing",
    correct: "Correcting",
  };
  const steps = [{ label: "Assigned", at: item.assignedAt }];
  if (item.claimedAt) steps.push({ label: "Claimed", at: item.claimedAt });
  if (item.preparingAt)
    steps.push({ label: "Preparing workspace", at: item.preparingAt });
  if (item.sendingAt && !item.acceptedAt)
    steps.push({ label: "Awaiting prompt acceptance", at: item.sendingAt });
  if (item.acceptedAt)
    steps.push({ label: "Prompt accepted", at: item.acceptedAt });
  if (item.workingAt)
    steps.push({ label: operation[item.operation], at: item.workingAt });
  if (item.status !== "running" && item.status !== "queued")
    steps.push({ label: assignmentLabel(item), at: undefined });
  return steps;
}

export function projectAgents(
  directory: AgentDirectory | undefined,
  projectId: string,
) {
  const active =
    directory?.dispatchVersion === 1 && directory.agentVersion === 1;
  return availableAgents(
    active
      ? {
          ...directory,
          workers: directory.workers.filter(
            (worker) => (worker.projectId ?? "") === projectId,
          ),
        }
      : { workers: [] },
    projectId,
  );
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
  const cloud = local
    ? local.kind === "cloud"
    : !!coordinator && permitted.some((item) => item.kind === "cloud");
  return {
    workerId,
    ready,
    coordinator,
    local,
    details,
    cloud,
    scoped,
    eligible,
    primary,
    choices,
    reviewers,
  };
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
        ? assignmentLabel(assignment)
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
        ? operations[assignment.operation]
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
  if (active.status === "running" && active.phase && active.phase !== "working")
    return active.name + " · " + assignmentLabel(active);
  if (active.status === "running")
    return (
      active.name +
      " is working on " +
      operations[active.operation].toLowerCase() +
      "."
    );
  if (agent?.status === "paused")
    return active.name + " is disabled. Check the agent on its device.";
  if (agent && !agent.online)
    return (
      active.name + " is offline. Work will start when its device reconnects."
    );
  return "Waiting for " + active.name + " to pick up the assignment.";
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
  if (active) return active.name + " · " + assignmentLabel(active);
  if (step.agentName)
    return (
      step.agentName +
      " · " +
      (step.status === "done" && step.evidence ? "Evidence saved" : step.status)
    );
}
