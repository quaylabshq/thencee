import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { type AgentDirectory, type RequestRouting } from "./inbox-routing.js";
import { createRequestId } from "../../lib/request-id.js";
import { invoke } from "../platform/product-command.js";
import { useWorkspaceScope } from "../platform/workspace-cache.js";
import { Button } from "../ui/button.js";
import { IconButton } from "../ui/icon-button.js";
import { useToasts } from "../ui/toasts.js";
import { InboxAgentIcon } from "./inbox-icons.js";
import {
  inboxAccessLost,
  inboxFailure,
  inboxRequest,
  type InboxAccount,
  type InboxMessage,
} from "./use-inbox.js";

export const statusLabels = {
  queued: "Queued",
  delivered: "Delivered",
  running: "Working",
  waiting: "Needs your answer",
  blocked: "Blocked",
  attention: "Needs attention",
  finished: "Finished",
  cancelled: "Cancelled",
};

export interface Step {
  id: string;
  label: string;
  status: "pending" | "active" | "blocked" | "done";
  evidence?: string;
  revision?: string;
  verified?: boolean;
  agentName?: string;
}
export interface Decision {
  id: string;
  question: string;
  answer: string;
  detail?: string;
  createdAt: string;
  supersedes?: string;
  replacedBy?: string;
  outdated?: boolean;
  target?: string;
  revision?: string;
  prompt?: Brief["prompt"];
  draft?: string;
}
export interface Brief {
  generalWorkVersion?: number;
  inboxThread?: boolean;
  ownerReview?: {
    id: string;
    revision?: string;
    snapshot: string;
    writeId: string;
    testId: string;
    summary: string;
  };
  target?: string;
  revision?: string;
  deliverable?: string;
  limits?: string;
  hold?: string;
  steps?: Step[];
  decisions?: Decision[];
  activity?: {
    id: string;
    actor: string;
    kind: string;
    text: string;
    createdAt: string;
  }[];
  prompt?: {
    kind: "input" | "decision" | "url" | "event" | "access";
    title: string;
    detail?: string;
    options?: string[];
    recommended?: string;
    reason?: string;
    supersedes?: string;
  };
  draft?: string;
  proof?: string;
  operation?: string;
  nextOwner?: string;
  activeDecisions?: string[];
  pending?: string[];
  linked?: { messageId: string; title: string }[];
  completed?: number;
  total?: number;
}
export interface Work extends RequestRouting {
  decisionOnly?: boolean;
  id: string;
  version: number;
  status: keyof typeof statusLabels;
  workerId: string;
  workerName: string;
  goal: string;
  summary?: string | null;
  question?: string | null;
  answer?: string | null;
  result?: string | null;
  evidence?: string | null;
  error?: string | null;

  messageId: string;
  title: string;
  updatedAt: string;
  projectId?: string | null;
  brief?: Brief;
}
export interface Workers extends AgentDirectory {
  experimental: boolean;
  manageUrl: string;
  coordinationVersion?: number;
  needsYou?: number;
  decisionContext?: Pick<
    InboxMessage,
    "id" | "projectId" | "status" | "revision" | "claimedByYou"
  >;
  requests?: Work[];
  work?: Work;
  history?: Work[];
}
export function useInboxWorkers(
  account: InboxAccount,
  enabled: boolean,
  messageId?: string,
) {
  const scope = useWorkspaceScope();
  return useQuery({
    queryKey: ["inbox", scope, "workers", messageId],
    enabled,
    queryFn: async () => {
      try {
        const data = await inboxRequest<Workers | null>(
          account,
          "workers",
          messageId ? { messageId, agentVersion: 1 } : { agentVersion: 1 },
        );
        return data?.experimental === true && Array.isArray(data.workers)
          ? data
          : null;
      } catch (error) {
        if (inboxAccessLost(error)) return null;
        throw error;
      }
    },
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: true,
    refetchInterval: ({ state }) => {
      if (!state.data) return false;
      const status = state.data.work?.status;
      if (
        state.data.requests?.some((item) =>
          ["running", "queued", "delivered"].includes(item.status),
        )
      )
        return 4_000;
      if (status === "queued" || status === "delivered" || status === "running")
        return 4_000;
      return 30_000;
    },
  });
}

export function WorkerSetup({
  state,
  compact,
}: {
  state: Workers;
  compact: boolean;
}) {
  const { notify } = useToasts();
  const [opening, setOpening] = useState(false);
  const open = async () => {
    setOpening(true);
    try {
      await invoke("open_web_link", { url: state.manageUrl });
    } catch {
      notify({ kind: "error", title: "Couldn’t open Cloud connections." });
    } finally {
      setOpening(false);
    }
  };
  const label =
    state.workers.length ||
    state.coordinators?.length ||
    state.executors?.length
      ? "Manage agents"
      : "Connect agent";
  return compact ? (
    <IconButton
      size="sm"
      icon={InboxAgentIcon}
      aria-label={label}
      title={label}
      onClick={() => void open()}
      disabled={opening}
    />
  ) : (
    <Button size="sm" onClick={() => void open()} disabled={opening}>
      {label}
    </Button>
  );
}

export function useWorkMutation(
  account: InboxAccount,
  message: InboxMessage,
  agentVersion?: number,
) {
  const scope = useWorkspaceScope();
  const client = useQueryClient();
  const { notify } = useToasts();
  const previous = useRef<{ key: string; requestId: string } | null>(null);
  const mutation = useMutation({
    gcTime: 0,
    mutationFn: (input: object) =>
      inboxRequest(account, "work", {
        ...input,
        messageId: message.id,
        ...(agentVersion === 1 &&
        (!("action" in input) || input.action !== "start" || "routing" in input)
          ? { agentVersion }
          : {}),
      }),
    onSuccess: () => {
      previous.current = null;
      return client.invalidateQueries({
        queryKey: ["inbox", scope, "workers"],
      });
    },
    onError: async (error) => {
      if (inboxAccessLost(error)) {
        const workers = { queryKey: ["inbox", scope, "workers"] };
        await client.cancelQueries(workers);
        client.setQueriesData(workers, null);
        notify({
          kind: "error",
          title: "Couldn’t save. Check your Inbox access.",
        });
      } else if (
        !inboxFailure(error, "conflict") &&
        !inboxFailure(error, "recovery_unavailable")
      )
        return;
      await client.invalidateQueries({ queryKey: ["inbox", scope] });
    },
  });

  const submit = (body: object, onSuccess?: () => void) => {
    const key = JSON.stringify(body);
    if (previous.current?.key !== key)
      previous.current = { key, requestId: createRequestId() };
    mutation.mutate(
      { ...body, requestId: previous.current.requestId },
      { onSuccess },
    );
  };
  return { mutation, submit };
}
