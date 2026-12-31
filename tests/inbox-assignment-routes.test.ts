import test from "node:test";
import assert from "node:assert/strict";
import {
  assignmentChoices,
  availableAgents,
  type AgentDirectory,
  type Executor,
  type Worker,
} from "../apps/mac/src/components/inbox/inbox-routing.js";

const projectId = "project";
const direct: Worker = {
  id: "direct",
  name: "Support",
  mode: "webhook",
  status: "verified",
};
const primary: Executor = {
  id: "primary",
  agentId: "one",
  projectId,
  name: "Workspace",
  provider: "codex",
  status: "verified",
  online: true,
  kind: "local",
  operations: ["investigate", "implement", "test", "correct"],
};
const reviewer: Executor = {
  ...primary,
  id: "reviewer",
  agentId: "two",
  name: "Review",
  provider: "claude",
  operations: ["review"],
};
const coordinator: Worker = {
  id: "coordinator",
  name: "Planner",
  mode: "scheduled",
  status: "verified",
  projectId,
  role: "coordinator",
  destinations: ["local"],
};
const directory = (
  overrides: Partial<AgentDirectory> = {},
): AgentDirectory => ({
  workers: [direct],
  orchestrationVersion: 1,
  agentVersion: 1,
  coordinators: [coordinator],
  executors: [primary, reviewer],
  ...overrides,
});

const choicesFor = (agents: AgentDirectory) =>
  assignmentChoices(availableAgents(agents, projectId));

await test("the assignment selector preserves direct and explicitly granted local routes", () => {
  const choices = choicesFor(
    directory({
      workers: [direct, { ...direct, id: "paused", status: "paused" }],
      executors: [
        primary,
        reviewer,
        { ...primary, id: "other-project", projectId: "other" },
        { ...primary, id: "cloud", kind: "cloud" },
        { ...primary, id: "paused-local", status: "paused" },
      ],
    }),
  );
  assert.deepEqual(
    choices.filter((item) => item.group === "Agents").map((item) => item.id),
    [direct.id],
  );
  assert.equal(choices[0].route.workerId, direct.id);
  assert.equal(choices[0].route.details, undefined);
  assert.deepEqual(
    choices
      .filter((item) => item.group === "Local agents")
      .map((item) => item.route.details),
    [
      {
        routing: "local",
        executorIds: [primary.id],
        operation: "implement",
        orchestrationVersion: 1,
      },
      {
        routing: "local",
        executorIds: [reviewer.id],
        operation: "review",
        orchestrationVersion: 1,
      },
    ],
  );
});

await test("coordinated implementation choices retain explicit independent review", () => {
  const implementation = (agents: AgentDirectory) =>
    choicesFor(agents).filter(
      (item) =>
        item.route.details?.routing === "coordinated" &&
        item.route.details.operation === "implement",
    );
  assert.deepEqual(
    implementation(directory()).map((item) => item.route.details),
    [
      {
        routing: "coordinated",
        executorIds: [primary.id, reviewer.id],
        orchestrationVersion: 1,
        agentVersion: 1,
        operation: "implement",
      },
    ],
  );
  assert.equal(implementation(directory({ executors: [primary] })).length, 0);
  assert.equal(
    implementation(
      directory({
        executors: [primary, { ...reviewer, provider: primary.provider }],
      }),
    ).length,
    0,
  );
  const ownerReview = implementation(
    directory({
      executors: [primary],
      ownerReviewVersion: 1,
    }),
  );
  assert.equal(ownerReview.length, 1);
  assert.deepEqual(ownerReview[0].route.details, {
    routing: "coordinated",
    executorIds: [primary.id],
    orchestrationVersion: 1,
    operation: "implement",
    agentVersion: 1,
    ownerReview: true,
  });
  assert.equal(ownerReview[0].label, coordinator.name);
});

await test("an unscoped coordinator requires distinct approved agents and online bridge delivery", () => {
  const legacy = { ...coordinator, destinations: undefined };
  const coordinated = (agents: AgentDirectory) =>
    choicesFor(agents).filter((item) => item.group === "Coordinators");
  assert.deepEqual(
    coordinated(directory({ coordinators: [legacy] })).map(
      (item) => item.route.details,
    ),
    [
      {
        routing: "coordinated",
        executorIds: [primary.id, reviewer.id],
        orchestrationVersion: 1,
      },
    ],
  );
  assert.equal(
    coordinated(
      directory({
        coordinators: [legacy],
        executors: [primary, { ...reviewer, agentId: primary.agentId }],
      }),
    ).length,
    0,
  );
  assert.equal(
    coordinated(
      directory({
        coordinators: [{ ...legacy, mode: "bridge", online: false }],
      }),
    ).length,
    0,
  );
});

await test("general work selects each executor once and carries instructions as a task", () => {
  const choices = choicesFor(
    directory({
      generalWorkVersion: 1,
      executors: [
        { ...primary, generalWork: true },
        { ...reviewer, generalWork: true },
      ],
    }),
  );
  assert.deepEqual(
    choices
      .filter((item) => item.group === "Local agents")
      .map((item) => [item.id, item.route.details?.operation]),
    [
      ["local/primary", "task"],
      ["local/reviewer", "task"],
    ],
  );
  assert.equal(
    choices.filter((item) => item.group === "Coordinators").length,
    1,
  );
});
