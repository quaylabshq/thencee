import { useEffect, useRef, useState } from "react";
import type { Project } from "../../types.js";
import {
  agentProviders,
  useAgentChange,
  type Directory,
  type Kind,
  type Provider,
  type Registry,
} from "./agent-registry.js";
import { selectedFolder, type Plan } from "./agent-setup-access.js";
import type { Trigger } from "./agent-trigger.js";

export function useAgentSetup({
  directory,
  data,
  projects,
  agentId,
  provider,
  selected,
  plans,
  destinations,
  trigger,
}: {
  directory: Directory;
  data: Registry;
  projects: Project[];
  agentId: string;
  provider: Provider;
  selected: Kind[];
  plans: Record<Kind, Plan>;
  destinations: Kind[];
  trigger: Trigger;
}) {
  const change = useAgentChange(directory);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);

  const [running, run] = useState(false),
    [started, start] = useState(false),
    [waiting, wait] = useState(false);
  const [checked, setChecked] = useState<Kind[]>([]);
  const [submitted, save] = useState(false);
  const connected = useRef(new Set<string>()),
    granted = useRef(new Set<string>());
  const coordinator = provider === "grok";
  const agent = data.agents.find((a) => a.id === agentId);
  const env = agent?.environments.find(
    (e) => e.id === plans.cloud.environmentId,
  );
  const statuses = selected.flatMap((kind) => {
    const plan = plans[kind];
    const current = agent?.environments.find(
      (e) => e.id === plan.environmentId && e.kind === kind,
    );
    return plan.scopes.map((scope) => {
      const grant = current?.grants.find(
        (g) => g.id === scope.executorId && g.projectId === scope.projectId,
      );
      if (
        !current ||
        !grant ||
        current.status === "paused" ||
        current.status === "attention" ||
        grant.status === "paused" ||
        grant.status === "attention"
      )
        return "unavailable";
      const expected = coordinator ? destinations : plan.operations;
      const actual: string[] =
        (coordinator ? grant.destinations : grant.operations) ?? [];
      if (
        actual.length !== expected.length ||
        expected.some((op) => !actual.includes(op))
      )
        return "unavailable";
      return current.status === "verified" &&
        grant.status === "verified" &&
        !current.testPending
        ? "verified"
        : "pending";
    });
  });
  const approved =
    statuses.length > 0 && statuses.every((s) => s === "verified");
  const approving = !coordinator && submitted && !approved;
  const unavailable = approving && statuses.includes("unavailable");
  const pickedUp = waiting && approved;
  const failed = waiting && !approved && !env?.testPending;
  const refresh = directory.refresh;
  const poll = (approving && !unavailable) || (waiting && !pickedUp && !failed);
  useEffect(() => {
    if (!poll) return;
    const id = window.setInterval(() => void refresh(), 5000);
    return () => window.clearInterval(id);
  }, [poll, refresh]);
  async function grant(kind: Kind) {
    const plan = plans[kind];
    for (const scope of plan.scopes) {
      if (!active.current) return false;
      if (granted.current.has(scope.executorId)) continue;
      const folder = selectedFolder(projects, scope);
      if (!coordinator && !folder) return false;
      if (
        !(await change.submit({
          action: "grantAgent",
          environmentId: plan.environmentId,
          executorId: scope.executorId,
          projectId: scope.projectId,
          operations: plan.operations,
          confirmed: true,
          ...(coordinator
            ? { destinations }
            : folder?.sourceId
              ? { sourceId: folder.sourceId }
              : {}),
        }))
      )
        return false;
      granted.current.add(scope.executorId);
    }
    return true;
  }
  async function test() {
    if (running || (!coordinator && selected.some((kind) => kind !== "local")))
      return;
    start(true);
    run(true);
    try {
      for (const kind of selected) {
        if (!active.current) return;
        if (checked.includes(kind)) continue;
        const plan = plans[kind],
          environmentId = plan.environmentId;
        if (!connected.current.has(environmentId)) {
          if (
            !(await change.submit({
              action: "connectAgent",
              agentId,
              environmentId,
              provider,
              kind,
              mode: coordinator ? trigger.mode : "runner",
              confirmed: true,
              name: agent?.name ?? agentProviders[provider],
              environmentName: plan.label.trim(),
              ...(kind === "local" &&
                !coordinator && { localSettings: plan.localSettings }),
              ...(plan.connectionId && { connectionId: plan.connectionId }),
            }))
          )
            return;
          connected.current.add(environmentId);
        }
        if (!active.current) return;
        if (coordinator) {
          if (!(await grant(kind)) || !active.current) return;
          if (
            !(await change.submit({
              action: "testAgent",
              environmentId,
              mode: trigger.mode,
              confirmed: true,
              ...(trigger.mode !== "scheduled" && {
                url: trigger.url.trim(),
                key: trigger.key.trim(),
              }),
            }))
          )
            return;
          wait(true);
        } else {
          if (!(await change.submit({ action: "verifyAgent", environmentId })))
            return;
          setChecked((prev) => [...prev, kind]);
        }
      }
    } finally {
      run(false);
    }
  }
  async function finish() {
    if (running || (!coordinator && selected.some((kind) => kind !== "local")))
      return;
    run(true);
    try {
      if (!coordinator)
        for (const kind of selected)
          if (!(await grant(kind)) || !active.current) return;
      save(true);
    } finally {
      run(false);
    }
  }
  return {
    test,
    finish,
    running,
    started,
    waiting,
    failed,
    checked,
    passed: coordinator
      ? pickedUp
      : selected.every((kind) => checked.includes(kind)),
    error: change.error,
    saved: submitted && approved,
    approving,
    unavailable,
    canEdit: !running && !connected.current.size,
    reset: () => {
      start(false);
      change.clear();
    },
  };
}
