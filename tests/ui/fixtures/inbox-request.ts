import { inboxFixture, inboxWorkers, waitingForAnswer } from "./inbox.js";
import type { Page } from "../support/test.js";

export const requestTitle = "Try a teammate’s skill";
const workerName = "Review agent";
const createdAt = "2026-12-16T09:43:00Z";
const updatedAt = "2026-12-16T10:08:00Z";
const title = "Allow a small API change?";
export const brief = {
  target: "thencee #546",
  revision: "b8214b9",
  limits: "No new access, telemetry or storage is authorized.",
  steps: [
    "Save updates the checklist",
    "View leaves the step open",
    "Local use completes it",
    "Hosted use completes it",
  ].map((label, index) => ({
    id: "step-" + index,
    label,
    status: index === 0 ? "active" : "pending",
  })),
  decisions: [
    {
      id: "b0000000-0000-4000-8000-000000000002",
      question: "Which agents should count?",
      answer: "Local and hosted agents",
      createdAt,
    },
  ],
  prompt: {
    kind: "decision",
    title,
    detail:
      "The hosted service sees a file read, but cannot tell whether the agent used the skill. Allow investigation using existing access checks. Stop before changing storage or permissions.",
    options: ["Allow within limits", "Keep on hold"],
    reason:
      "The current service cannot distinguish a read from use. Ask for a narrowly scoped API change. Continue independent work.",
  },
  activity: [
    { actor: "You", text: "Check the Home checklist." },
    { actor: workerName, text: "Review picked up." },
    { actor: workerName, text: "Which paths should count?" },
    {
      actor: "You",
      text: "Require actual use of a teammate’s skill in the active project, both locally and hosted. Fix the delayed save too.",
    },
    {
      actor: workerName,
      text: "The delayed-save fix passed 15 Home tests locally. May I make a limited API change?",
    },
  ].map((entry, index) => ({
    ...entry,
    id: "event-" + index,
    kind: "update",
    createdAt: index === 4 ? updatedAt : createdAt,
  })),
  operation: "request_decision",
  nextOwner: "You",
  activeDecisions: ["Local and hosted use required"],
  total: 4,
  completed: 0,
};
export const requestWork = {
  ...waitingForAnswer.work,
  workerName,
  goal: "Review the Home checklist",
  question: title,
  updatedAt,
  messageId: "f0000000-0000-4000-8000-000000000001",
  title: requestTitle,
  summary:
    "The save fix passed 15 Home tests locally. Both local and hosted use are now required.",
  brief,
};
export const requestWorkers = {
  experimental: true,
  coordinationVersion: 1,
  needsYou: 1,
  workers: [{ ...inboxWorkers.workers[0], name: workerName }],
  requests: [requestWork],
  work: requestWork,
};
export async function requestFixture(
  page: Page,
  work: Record<string, unknown> | null = requestWork,
) {
  await inboxFixture(page, {
    workers: {
      ...requestWorkers,
      work: work ?? undefined,
      requests: work ? [work] : [],
    },
    firstRequest: {
      title: requestTitle,
      projectName: "Home checklist",
      body: "Review the Home checklist",
    },
    threadReplies: 1,
  });
  await page.getByRole("button", { name: "Inbox", exact: true }).click();
}
