import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import {
  deliveryNotice,
  lastAssignment,
  recoveryAction,
  type AgentDirectory,
  type RequestRouting,
} from "./inbox-routing.js";
import { createRequestId } from "../../lib/request-id.js";
import { invoke } from "../platform/product-command.js";
import { useWorkspaceScope } from "../platform/workspace-cache.js";
import { Button } from "../ui/button.js";
import { Field } from "../ui/field.js";
import { Icon } from "../ui/icon.js";
import { IconButton } from "../ui/icon-button.js";
import { Textarea } from "../ui/textarea.js";
import { useToasts } from "../ui/toasts.js";
import {
  InboxAgentIcon,
  InboxDestinationIcon,
  InboxPrivateIcon,
} from "./inbox-icons.js";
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

interface WorkProps {
  account: InboxAccount;
  message: InboxMessage;
}

export function InboxWork({ account, message }: WorkProps) {
  const query = useInboxWorkers(account, true, message.id);
  if (query.isError && query.data === undefined)
    return (
      <p role="alert" className="inbox-action-error">
        Couldn’t load private work.{" "}
        <Button size="sm" onClick={() => void query.refetch()}>
          Try again
        </Button>
      </p>
    );
  if (!query.data) return null;
  const work = query.data.work;
  return (
    <PrivateWork
      key={JSON.stringify([
        message.id,
        message.revision,
        work?.id,
        work?.version,
      ])}
      account={account}
      message={message}
      state={query.data}
      refreshFailed={query.isError}
      refresh={query.refetch}
    />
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

function PrivateWork({
  account,
  message,
  state,
  refreshFailed,
  refresh,
}: WorkProps & {
  state: Workers;
  refreshFailed: boolean;
  refresh: () => Promise<unknown>;
}) {
  const selection = useId();
  const [workerId, setWorkerId] = useState("");
  const [draft, setDraft] = useState("");
  const [starting, setStarting] = useState(false);
  const select = useRef<HTMLSelectElement>(null);
  const goal = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (starting) (select.current?.value ? goal : select).current?.focus();
  }, [starting]);
  const { mutation, submit: send } = useWorkMutation(
    account,
    message,
    state.agentVersion,
  );
  const { work } = state;
  const unavailable = inboxFailure(mutation.error, "recovery_unavailable");
  const recovery =
    !unavailable &&
    !work?.decisionOnly &&
    recoveryAction(work, state.agentVersion);
  const notice =
    deliveryNotice(lastAssignment(work), work?.error, unavailable) ??
    work?.error;
  const workers = state.workers.filter(
    (worker) => worker.status === "verified",
  );
  const terminal =
    !work || work.status === "finished" || work.status === "cancelled";
  const available =
    message.status === "open" ||
    (message.status === "claimed" && message.claimedByYou);
  const canStart = terminal && available;
  if (!work && (!canStart || !state.workers.length)) return null;
  const worker = workers.find(
    (item) => item.id === (terminal ? workerId : work.workerId),
  );
  const waiting = work?.status === "waiting";
  const scheduled = worker?.mode === "scheduled";
  const busy = mutation.isPending || refreshFailed;
  const submit = (action: "start" | "answer" | "cancel") => {
    if (busy || (action === "start" ? !worker : !work)) return;
    const body =
      action === "start"
        ? {
            action,
            workerId: worker?.id,
            goal: draft.trim(),
            expectedRevision: message.revision,
          }
        : {
            action,
            workId: work?.id,
            version: work?.version,
            ...(action === "answer" ? { answer: draft.trim() } : {}),
          };
    send(body);
  };
  return (
    <section aria-label="Private agent work" className="inbox-work">
      <div className="inbox-work-heading">
        <Icon icon={InboxPrivateIcon} size="sm" />
        <span>Private</span>
        <strong>
          <bdi>{work?.workerName || "Agent work"}</bdi>
        </strong>
        {work && (
          <span role="status">
            {scheduled && work.status === "queued"
              ? "Queued · Checks every 5 minutes"
              : statusLabels[work.status]}
          </span>
        )}
        {canStart && !starting && workers.length > 0 && (
          <Button
            size="sm"
            onClick={() => {
              if (!draft)
                setWorkerId(workers.length === 1 ? workers[0].id : "");
              setStarting(true);
            }}
            disabled={busy}
          >
            Start work
          </Button>
        )}
      </div>
      {work && (
        <>
          <p>{work.goal}</p>
          {work.summary &&
            work.summary.trim() !== work.error?.trim() &&
            work.summary.trim() !== notice?.trim() && <p>{work.summary}</p>}
          {work.question && (
            <p>{waiting ? <strong>{work.question}</strong> : work.question}</p>
          )}
          {work.answer && <p>Your answer · {work.answer}</p>}
          {work.result && (
            <p>
              <strong>Result</strong> · {work.result}
            </p>
          )}
          {work.evidence && <p>Evidence · {work.evidence}</p>}
          {notice && <p role="alert">{notice}</p>}
        </>
      )}
      {available && (terminal ? !workers.length : !worker) && (
        <p>Open Manage agents to verify access to this Inbox.</p>
      )}
      {(starting || waiting) && (
        <>
          {starting && (
            <Field id={selection} label="Agent" size="sm" disabled={busy}>
              <select
                id={selection}
                ref={select}
                className="th-field__input inbox-destination"
                disabled={busy}
                value={worker?.id || ""}
                onChange={(event) => setWorkerId(event.target.value)}
              >
                <option value="" disabled>
                  Choose an agent
                </option>
                {workers.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name} ·{" "}
                    {item.mode === "scheduled" ? "Every 5 minutes" : "Instant"}
                  </option>
                ))}
              </select>
              <Icon
                icon={InboxDestinationIcon}
                size="sm"
                className="inbox-destination-chevron"
              />
            </Field>
          )}
          <Textarea
            label={waiting ? "Private answer" : "What should the agent do?"}
            ref={goal}
            rows={2}
            maxLength={4000}
            value={draft}
            disabled={busy || (waiting && (!worker || !available))}
            onChange={(event) => setDraft(event.target.value)}
          />
        </>
      )}
      {(!terminal || starting) && (
        <div className="inbox-reader-actions">
          {(starting || waiting) && (
            <Button
              size="sm"
              variant="primary"
              disabled={busy || !draft.trim() || !worker || !available}
              onClick={() => submit(waiting ? "answer" : "start")}
            >
              {waiting ? "Send answer" : "Send to agent"}
            </Button>
          )}
          {recovery && work && (
            <Button
              size="sm"
              disabled={busy || !worker || !available}
              onClick={() =>
                send({ ...recovery, workId: work.id, version: work.version })
              }
            >
              {recovery.action === "resumeWorker"
                ? "Continue session"
                : "Retry work"}
            </Button>
          )}
          <Button
            size="sm"
            variant="tertiary"
            disabled={busy}
            onClick={() => (starting ? setStarting(false) : submit("cancel"))}
          >
            {starting ? "Back" : "Cancel work"}
          </Button>
        </div>
      )}
      {refreshFailed ? (
        <p role="alert">
          Couldn’t refresh private work.{" "}
          <Button size="sm" onClick={() => void refresh()}>
            Try again
          </Button>
        </p>
      ) : (
        mutation.isError &&
        !unavailable && (
          <p role="alert">
            {inboxFailure(mutation.error, "conflict")
              ? "This request changed. Check its latest status."
              : "Couldn’t update private work. Try again."}
          </p>
        )
      )}
    </section>
  );
}
