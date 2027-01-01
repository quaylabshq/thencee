import type { WorkerSettings } from "./worker-settings.js";
import { listen } from "@tauri-apps/api/event";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { createRequestId } from "../../lib/request-id.js";
import type { Snapshot } from "../../types.js";
import {
  inboxRequest,
  inboxAccessLost,
  inboxFailure,
} from "../platform/inbox-command.js";
import { providerNames, type Operation } from "../platform/agent-operations.js";
import { useWorkspaceQuery } from "../platform/use-workspace-query.js";
import { useWorkspaceScope } from "../platform/workspace-cache.js";

export const agentProviders = { ...providerNames, grok: "Grokbot" };
export type Provider = keyof typeof agentProviders;
type State = "pending" | "verified" | "paused" | "attention";
export interface Grant {
  projectPaused?: boolean;
  approvalRevision?: number;
  inboxDelegation?: boolean;
  inboxThreads?: boolean;
  allowInboxWork?: boolean;
  repository?: string;
  checkStatus?: string;
  checkId?: string;
  testPending?: boolean;
  id: string;
  projectId: string;
  operations: (Operation | "task")[];
  status: State;
  online: boolean;
  destinations?: Kind[];
  error?: string;
}
export type Kind = "local" | "cloud";
export interface Environment {
  id: string;
  name: string;
  role: "coordinator" | "executor";
  kind: Kind;
  hosted?: boolean;
  setupPrompt?: string;
  subscribed?: boolean;
  subscriptionExpiresAt?: string;
  providerEnvironment?: string;
  wakeStatus?: string;
  mode: "runner" | "scheduled" | "webhook" | "bridge";
  status: State;
  operations: Operation[];
  connectionId?: string;
  projectIds?: string[];
  grants: Grant[];
  lastVerifiedAt?: string;
  hasWebhook?: boolean;
  testPending?: boolean;
  prompt?: string;
}
export function grantAvailability(
  env: Environment,
  grant: Grant,
  mcp: boolean,
  registration: boolean,
) {
  const coordinator = env.role === "coordinator";
  if (grant.status !== "verified") {
    if (grant.status === "paused") return "Paused";
    if (grant.status === "pending")
      return coordinator || mcp || env.hosted ? "Needs test" : "Needs approval";
    return "Needs attention";
  }
  if (
    mcp &&
    (env.status !== "verified" || !env.projectIds?.includes(grant.projectId))
  )
    return "Messaging only";
  if (env.status !== "verified" || env.testPending) return "Needs test";
  if (env.hosted) {
    if (!env.subscribed || !env.projectIds?.includes(grant.projectId))
      return "Needs attention";
    return grant.allowInboxWork ? "Available" : "Private requests only";
  }
  if (coordinator) {
    if (
      (registration || mcp) &&
      (!grant.inboxDelegation || !grant.destinations?.length)
    )
      return mcp ? "Messaging only" : "Needs Inbox access";
    if (env.mode === "webhook" && !env.hasWebhook) return "Needs attention";
    if (env.mode !== "bridge") return "Available";
  } else if (registration) {
    if (
      !grant.inboxThreads ||
      (!mcp && (env.kind === "cloud" || !grant.operations.length))
    )
      return mcp ? "Messaging only" : "Private requests only";
  }
  return grant.online ? "Available" : "Offline";
}
export function availableInboxGrants(data: Registry) {
  const registration = data.inboxRegistrationVersion === 1;
  return data.agents.flatMap(({ provider, environments }) =>
    environments.flatMap((env) =>
      env.grants
        .filter(
          (grant) =>
            grantAvailability(env, grant, provider === "mcp", registration) ===
            "Available",
        )
        .map((grant) => ({ env, grant })),
    ),
  );
}
export interface Agent {
  id: string;
  name: string;
  provider: Provider | "mcp";
  instruction?: string;
  applyToAllWorkers?: boolean;
  environments: Environment[];
}
interface Connection {
  id: string;
  name: string;
  projectIds: string[];
  agentEligible?: boolean;
  agentPrepared?: boolean;
}
export interface Registry {
  experimental: true;
  agentVersion: 1;
  generalWorkVersion?: number;
  agents: Agent[];
  bridgeVersion?: number;
  inboxRegistrationVersion?: number;
  mcpOrchestratorSetupPrompt?: string;
  mcpWorkerSetupPrompt?: string;
  projects: { id: string; name: string }[];
  localExecutors?: {
    id: string;
    name: string;
    provider: "claude" | "codex";
    projectId: string;
    localSettings?: WorkerSettings;
  }[];
  localEnvironments: {
    localSettings?: WorkerSettings;
    id: string;
    bridge?: boolean;
    hasWebhook?: boolean;
  }[];
  connections: Connection[];
  routineConnectorUrl?: string;
  agentSetupPrompt?: string;
  cloudVersion?: number;
  cloudInboxVersion?: number;
  cloudProofAvailable?: boolean;
  cloudSubscriptionVersion?: number;
  cloudConnections?: (Connection & {
    provider: Provider;
    inboxOperations?: string[];
  })[];
  cloudRepositories?: {
    projectId: string;
    repositoryId: string;
    repository: string;
  }[];
  coordinatorSetupPrompt?: string;
}
export interface Probe {
  installed: boolean;
  cliVersion?: string;
  resumeSupported?: boolean;
  signedIn: boolean;
  supported: boolean;
  operations: Operation[];
}
export function useAgentRegistry(state: Snapshot, open: boolean) {
  const accountId = state.user ?? "",
    serviceOrigin = state.config?.apiUrl ?? "";
  const account = { accountId, serviceOrigin };
  const query = useWorkspaceQuery(
    ["account-agents", accountId, serviceOrigin],
    async () => {
      try {
        const data = await inboxRequest<Registry | null>(account, "agents", {});
        return data?.experimental === true &&
          data.agentVersion === 1 &&
          [
            data.agents,
            data.projects,
            data.connections,
            data.localEnvironments,
          ].every(Array.isArray)
          ? data
          : null;
      } catch (e) {
        if (inboxAccessLost(e) || inboxFailure(e, "unsupported")) return null;
        throw e;
      }
    },
    null,
    undefined,
    !!accountId && !!serviceOrigin,
  );
  const client = useQueryClient();
  const scope = useWorkspaceScope();
  const visible = !!query.data;
  useEffect(() => {
    if (!open || !visible) return;
    const listener = listen(
      "inbox-executors-changed",
      () =>
        void client.invalidateQueries({ queryKey: ["account-agents", scope] }),
    ).catch(() => undefined);
    return () => {
      void listener.then((stop) => stop?.());
    };
  }, [client, scope, open, visible]);
  return {
    account,
    scope,
    data:
      query.result.isError || !query.result.isFetchedAfterMount
        ? null
        : query.data,
    refresh: query.refresh,
    loading: query.loading,
  };
}
export type Directory = ReturnType<typeof useAgentRegistry>;
export type Command = Record<string, unknown> &
  (
    | { action: string; environmentId: string }
    | { action: "setLocalWorkerSettings"; executorId: string }
    | {
        action: "setWorkerInstruction";
        agentId: string;
        instruction: string;
        applyToAllWorkers: boolean;
      }
  );
export function useAgentChange(directory: Directory) {
  const client = useQueryClient();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const pending = useRef(false);
  const previous = useRef<{ payload: string; id: string } | null>(null);
  const submit = async (input: Command) => {
    if (!directory.data || pending.current) return false;
    const payload = JSON.stringify({
      ...input,
      key: undefined,
      url: undefined,
    });
    if (previous.current?.payload !== payload)
      previous.current = { payload, id: createRequestId() };
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      await inboxRequest(directory.account, "agent", {
        ...input,
        requestId: previous.current.id,
        agentVersion: 1,
      });
      previous.current = null;
      await Promise.all([
        directory.refresh(),
        client.invalidateQueries({ queryKey: ["inbox", directory.scope] }),
      ]);
      return true;
    } catch (e) {
      if (inboxAccessLost(e) || inboxFailure(e, "conflict"))
        await directory.refresh();
      setError(
        inboxFailure(e, "provider_changed")
          ? "Sign in with the account paired to this environment or connect a new environment."
          : inboxFailure(e, "conflict")
            ? "Access changed. Check the environment and project before retrying."
            : inboxFailure(e, "invalid_submission")
              ? "Check your sign-in, project and connection details."
              : "Couldn’t confirm the change. Refresh to check access or retry.",
      );
      return false;
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  return {
    submit,
    busy,
    error,
    clear: () => {
      previous.current = null;
      setError("");
    },
  };
}
