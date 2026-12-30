import {
  ArrowRightIcon,
  ArrowUpIcon,
  BoxIcon,
  ChevronRightIcon,
  CodeXmlIcon,
  FileTextIcon,
  HistoryIcon,
  MessageSquareIcon,
  ListIcon,
  ShieldCheckIcon,
  UserIcon,
} from "lucide-react";
import { OwnerReview } from "./inbox-owner-review.js";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Button } from "../ui/button.js";
import { EmptyState } from "../ui/empty-state.js";
import { Icon } from "../ui/icon.js";
import { IconButton } from "../ui/icon-button.js";
import { SegmentedControl } from "../ui/segmented-control.js";
import {
  InboxPrivateIcon,
  InboxRefreshIcon,
  InboxTeamIcon,
} from "./inbox-icons.js";
import {
  Fact,
  RequestPanel,
  requestTime,
  type Change,
  type Panel,
} from "./inbox-request-panels.js";
import { AgentApprovals } from "./inbox-agents.js";
import {
  agentRows,
  availableAgents,
  executionProgress,
  recoveryAction,
  deliveryNotice,
  lastAssignment,
} from "./inbox-routing.js";
import {
  statusLabels,
  useWorkMutation,
  type Work,
  type Workers,
} from "./inbox-work.js";
import {
  inboxFailure,
  type InboxAccount,
  type InboxDetail,
  type InboxMessage,
} from "./use-inbox.js";
import "./inbox-request.css";

const groups = ["Needs you", "Working", "Finished", "All"] as const;
type Group = (typeof groups)[number];
function group(work: Work): Group {
  if (
    work.status === "blocked" &&
    work.brief?.nextOwner !== "You" &&
    work.brief?.prompt?.kind === "event"
  )
    return "Working";
  if (["waiting", "blocked", "attention"].includes(work.status))
    return "Needs you";
  if (["finished", "cancelled"].includes(work.status)) return "Finished";
  return "Working";
}

function coordinating(work?: Work | null) {
  return work?.routing === "coordinated" &&
    ["queued", "running", "delivered"].includes(work.status)
    ? work.assignments?.find((item) => item.status === "waiting")
    : undefined;
}

function requestStatus(work: Work) {
  const { status, brief, assignments } = work;
  if (status === "waiting" || (status === "blocked" && brief?.prompt))
    return brief?.prompt?.kind === "event"
      ? "Waiting for event"
      : "Waiting for you";
  if (coordinating(work)) return "Waiting for coordinator";
  if (
    (status === "queued" || status === "delivered") &&
    assignments?.some((item) => item.status === "running")
  )
    return "Working";
  if (status === "queued" && brief?.operation === "resume") return "Resuming";
  return statusLabels[status];
}

export function RequestList({
  state,
  onRead,
  refresh,
  failed,
  filter,
  setFilter,
}: {
  state: Workers;
  onRead: (id: string) => void;
  refresh: () => void;
  failed: boolean;
  filter: Group;
  setFilter: (next: Group) => void;
}) {
  const all = state.requests ?? [];
  const visible = all.filter(
    (item) => filter === "All" || group(item) === filter,
  );
  return (
    <section className="request-list" aria-label="Private requests">
      <div className="inbox-reader-actions">
        <SegmentedControl
          label="Request status"
          value={filter}
          options={groups.map((value) => ({ value, label: value }))}
          onChange={setFilter}
        />
        <IconButton
          icon={InboxRefreshIcon}
          size="sm"
          variant="tertiary"
          aria-label="Refresh requests"
          onClick={refresh}
        />
      </div>
      {failed && (
        <p role="alert">
          Couldn’t refresh requests.{" "}
          <Button size="sm" onClick={refresh}>
            Try again
          </Button>
        </p>
      )}
      {visible.length === 0 && (
        <EmptyState
          title="No requests here"
          description="Open a message to assign a private request."
        />
      )}
      {visible.map((item) => (
        <Button
          key={item.id}
          id={"inbox-message-" + item.messageId}
          className="request-row"
          onClick={() => onRead(item.messageId)}
        >
          <span>
            <b>{item.title}</b>
            <small>
              {item.workerName} · {requestTime(item.updatedAt)}
            </small>
            <span>
              {(item.status === "waiting" && item.question) ||
                item.result ||
                ((item.status === "attention" || item.status === "blocked") &&
                  deliveryNotice(lastAssignment(item), item.error)) ||
                item.error ||
                item.summary ||
                item.goal}
            </span>
          </span>
          {item.brief?.total != null && !item.brief.inboxThread && (
            <small>
              {item.brief.completed} of {item.brief.total}
            </small>
          )}
          <span className="request-status">
            {group(item) === "Needs you" ? "Needs you" : requestStatus(item)}
          </span>
          <Icon icon={ChevronRightIcon} size="sm" />
        </Button>
      ))}
    </section>
  );
}

function SectionLink({
  label,
  hint,
  click,
}: {
  label: string;
  hint?: ReactNode;
  click: () => void;
}) {
  return (
    <Button className="request-section-link" onClick={click}>
      {label}
      <span>
        {hint}
        <Icon icon={ChevronRightIcon} size="sm" />
      </span>
    </Button>
  );
}

function RequestLinks({
  open,
  collapsed,
  state,
}: {
  open: (panel: Panel) => void;
  collapsed: boolean;
  state: Workers;
}) {
  const { work } = state;
  const brief = work?.brief;
  const steps = brief?.steps ?? [];
  const decisions = brief?.decisions ?? [];
  const threads = 1 + (brief?.linked?.length ?? 0);
  const activity = brief?.activity?.length;
  return (
    <section className="request-links" aria-label="Request details">
      {work?.routing && (
        <SectionLink
          label="Agents"
          hint={
            agentRows(work, state.executors).length +
            (work.routing === "coordinated" ? 1 : 0)
          }
          click={() => open("Agents")}
        />
      )}
      {steps.length > 0 &&
        (brief?.inboxThread ? (
          <details className="request-labels">
            <summary>Checkpoints</summary>
            <ul>
              {steps.map((step) => (
                <li key={step.id}>{step.label}</li>
              ))}
            </ul>
          </details>
        ) : (
          <SectionLink
            label="Progress"
            hint={
              steps.filter((step) => step.status === "done").length +
              " of " +
              steps.length
            }
            click={() => open("Progress")}
          />
        ))}
      {!collapsed && (
        <>
          <SectionLink
            label="Request brief"
            click={() => open("Request brief")}
          />
          <SectionLink
            label={threads > 1 ? "Source threads" : "Source thread"}
            hint={threads > 1 ? threads : undefined}
            click={() => open("Source threads")}
          />
          {decisions.length > 0 && (
            <SectionLink
              label="Decisions"
              hint={decisions.length}
              click={() => open("Decisions")}
            />
          )}
          {activity || state.history?.length ? (
            <SectionLink
              label="Recent activity"
              hint={activity}
              click={() => open("Activity")}
            />
          ) : null}
          {work &&
            (!brief?.inboxThread ||
              work.evidence ||
              brief.proof ||
              work.assignments?.some(
                (item) => item.evidence || item.stepEvidence?.length,
              )) && (
              <SectionLink
                label="Test evidence"
                click={() => open("Test evidence")}
              />
            )}
          {brief?.draft && work?.status !== "waiting" && (
            <SectionLink
              label="Issue draft"
              click={() => open("Issue draft")}
            />
          )}
          {decisions.some(
            (item) =>
              item.prompt?.kind === "url" && !item.replacedBy && !item.outdated,
          ) && (
            <SectionLink label="Issue link" click={() => open("Issue link")} />
          )}
        </>
      )}
    </section>
  );
}

function Checkpoint({ work, target }: { work?: Work; target: string }) {
  const brief = work?.brief;
  return (
    <section className="request-updates">
      <h3>
        Current checkpoint{" "}
        <span>{[target, brief?.revision].filter(Boolean).join(" · ")}</span>
      </h3>
      <Fact label="Last update">
        {work?.result || work?.summary || work?.goal || "Awaiting assignment"}
      </Fact>
      <Fact label="Prior work">{brief?.proof || work?.evidence}</Fact>
      <Fact label="Active rule">
        {brief?.activeDecisions?.join("\n") || brief?.limits}
      </Fact>
      <Fact label="Pending">{brief?.pending?.join("\n")}</Fact>
      <Fact label="Next owner">{brief?.nextOwner || "You"}</Fact>
      <Fact label="Operation">
        <code>{brief?.operation ?? "assign"}</code>
      </Fact>
    </section>
  );
}

interface RequestProps {
  account: InboxAccount;
  message: InboxDetail;
  messages: InboxMessage[];
  state: Workers;
  refreshFailed: boolean;
  refresh: () => void;
  headerActions: HTMLDivElement | null;
  back: () => void;
  source: (id: string) => void;
}

export function InboxRequest(props: RequestProps) {
  const [agent, setAgent] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const { state, message } = props;
  return (
    <RequestView
      {...props}
      key={JSON.stringify([message.id, message.revision, state.work?.id])}
      agent={agent}
      setAgent={setAgent}
      collapsed={collapsed}
      toggle={() => setCollapsed(!collapsed)}
    />
  );
}

function RequestView({
  account,
  message,
  messages,
  state,
  refreshFailed,
  refresh,
  headerActions,
  back,
  source,
  agent,
  setAgent,
  collapsed,
  toggle,
}: RequestProps & {
  agent: boolean;
  setAgent: (agent: boolean) => void;
  collapsed: boolean;
  toggle: () => void;
}) {
  const { work } = state;
  const brief = work?.brief ?? {};
  const [panel, setPanel] = useState<Panel>();
  const [openedAt, setOpenedAt] = useState<number>();
  const staleEditor =
    openedAt !== work?.version &&
    (typeof panel === "object" ||
      panel === "Progress" ||
      panel === "Test evidence" ||
      panel === "Source threads" ||
      panel === "Edit brief" ||
      panel === "Cancel work" ||
      panel === "Assign agent");
  const [note, setNote] = useState("");
  const backButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    backButton.current?.focus({ preventScroll: true });
  }, []);
  const { mutation, submit } = useWorkMutation(
    account,
    message,
    state.agentVersion,
  );
  const open = (next: Panel) => {
    if (mutation.isPending) return;
    mutation.reset();
    setOpenedAt(work?.version);
    setPanel(next);
  };
  const busy = mutation.isPending || refreshFailed;
  const send = (change: Change) => {
    if (busy || agent || staleEditor) return;
    const body =
      change.action === "start"
        ? { ...change, expectedRevision: message.revision }
        : { ...change, workId: work?.id, version: work?.version };
    submit(body, () => {
      setPanel(undefined);
      if (change.action === "edit" && change.note) setNote("");
    });
  };
  const unavailable = inboxFailure(mutation.error, "recovery_unavailable");
  const recovery =
    !work?.decisionOnly &&
    !unavailable &&
    recoveryAction(work, state.agentVersion);
  const notice =
    work && ["blocked", "attention"].includes(work.status)
      ? (deliveryNotice(lastAssignment(work), work.error, unavailable) ??
        work.error)
      : work?.error;
  const error = staleEditor
    ? "The request changed. Copy your draft, then reopen it to review the latest version."
    : refreshFailed
      ? "Couldn’t refresh private work."
      : mutation.isError && !unavailable
        ? inboxFailure(mutation.error, "conflict")
          ? "This request changed. Review the latest version."
          : inboxFailure(mutation.error, "invalid_submission")
            ? "Check the request details and try again."
            : "Couldn’t update private work. Try again."
        : undefined;
  const activeWorkers = availableAgents(state, message.projectId);
  const assigned = (
    work?.routing === "local"
      ? activeWorkers.executors
      : work?.routing === "coordinated"
        ? activeWorkers.coordinators
        : activeWorkers.direct
  ).find((item) => item.id === work?.workerId);
  const review = work?.status === "waiting" ? brief.ownerReview : undefined;
  const pending =
    work?.status === "waiting" &&
    work.assignments?.find((item) => item.status === "waiting");
  const claimed = message.status === "claimed" && message.claimedByYou;
  const available = message.status === "open" || claimed;
  const writable = Boolean(
    work &&
    work.status !== "cancelled" &&
    (brief.inboxThread
      ? claimed && work.messageId === message.id && work.workerId
      : assigned && available),
  );
  const finished = work?.status === "finished";
  const terminal = finished || work?.status === "cancelled";
  const prompt =
    work?.status === "waiting" || work?.status === "blocked"
      ? brief.prompt
      : undefined;
  const waiting =
    work?.status === "waiting" ||
    (work?.status === "blocked" && !!prompt && prompt.kind !== "event");
  const options = prompt?.options ?? [];
  const target = brief.target || message.projectName || "Request brief";
  const suggested =
    activeWorkers.direct.length === 1 ? activeWorkers.direct[0] : undefined;
  const status = work ? requestStatus(work) : "New request";
  const active =
    !terminal && work?.assignments?.find((item) => item.status === "running");
  const waitingForCoordinator = coordinating(work);
  const progress =
    work?.decisionOnly || (active && active.operation === "task")
      ? undefined
      : executionProgress(work, state.executors);
  const worker =
    (pending && pending.name) ||
    waitingForCoordinator?.name ||
    (active && active.name);
  const title =
    waiting || prompt?.kind === "event"
      ? (review ? "Review the tested changes" : prompt?.title) ||
        work?.question ||
        "Your answer is needed"
      : waitingForCoordinator?.question ||
        (!brief.inboxThread &&
          !terminal &&
          brief.steps?.find((step) => step.status === "active")?.label);
  const description = !work
    ? message.body
    : waiting || prompt?.kind === "event"
      ? (agent ? prompt?.reason : prompt?.detail) ||
        prompt?.detail ||
        work.summary ||
        work.goal
      : work.result || work.summary || work.goal;
  const header = (
    <div className="request-controls">
      <IconButton
        icon={InboxRefreshIcon}
        size="sm"
        variant="tertiary"
        aria-label="Refresh Inbox"
        title="Refresh Inbox"
        onClick={refresh}
      />
      {!work?.decisionOnly && (
        <IconButton
          icon={ListIcon}
          size="sm"
          variant="tertiary"
          aria-label="Request details"
          title="Request details"
          aria-expanded={!collapsed}
          onClick={toggle}
        />
      )}
    </div>
  );
  return (
    <section className="inbox-request" aria-label="Private agent work">
      {headerActions ? createPortal(header, headerActions) : header}
      <nav className="request-navigation" aria-label="Request navigation">
        <div className="request-breadcrumb">
          <Button
            ref={backButton}
            aria-label="Back to Inbox"
            size="sm"
            variant="tertiary"
            onClick={back}
          >
            Inbox
          </Button>
          <time dateTime={work?.updatedAt || message.createdAt}>
            {requestTime(work?.updatedAt || message.createdAt)}
          </time>
        </div>
        <div className="request-heading">
          <h1 aria-current="page" dir="auto" title={message.title}>
            {message.title}
          </h1>
          <span className="request-status" role="status">
            {status}
          </span>
        </div>
      </nav>
      <div className="request-body">
        <article className="request-main">
          <div className="request-meta">
            <Icon
              icon={message.projectId ? InboxTeamIcon : InboxPrivateIcon}
              size="sm"
            />
            <span>
              {message.projectId ? message.projectName || "Team" : "Only me"}
              {work?.routing === "coordinated" && (
                <>
                  {" "}
                  · Coordinated by <bdi>{work.workerName}</bdi>
                </>
              )}
              {!work && (
                <>
                  {" "}
                  · <bdi>{message.authorName}</bdi>
                </>
              )}
            </span>
          </div>
          <section className="request-action">
            {work &&
              (agent ||
                waiting ||
                worker ||
                work.routing !== "coordinated") && (
                <div className="request-kicker">
                  <Icon
                    icon={
                      agent ? CodeXmlIcon : waiting ? InboxPrivateIcon : BoxIcon
                    }
                    size="sm"
                  />
                  {agent ? (
                    "Agent view"
                  ) : (
                    <>
                      {waiting && "Private decision · "}
                      <bdi>{worker || work.workerName}</bdi>
                    </>
                  )}
                </div>
              )}
            {title && <h2>{title}</h2>}
            {waiting &&
              !agent &&
              work?.question &&
              work.question !== title &&
              work.question !== description && <p>{work.question}</p>}
            {description &&
              description !== title &&
              description !== review?.summary &&
              description.trim() !== work?.error?.trim() &&
              description.trim() !== notice?.trim() &&
              description !== message.title && <p>{description}</p>}
            {notice && <p role="alert">{notice}</p>}
            {progress && !waiting && !terminal && progress !== description && (
              <small>{progress}</small>
            )}
            {!progress &&
              !worker &&
              work?.status === "queued" &&
              assigned &&
              "mode" in assigned &&
              assigned.mode === "scheduled" && (
                <small>Checks every 5 minutes</small>
              )}
            {prompt?.supersedes && (
              <Button
                className="request-resource"
                onClick={() => open("Decisions")}
              >
                <Icon icon={HistoryIcon} />
                Replaces the prior decision
              </Button>
            )}
            {brief.draft && waiting && (
              <Button onClick={() => open("Issue draft")}>
                <Icon icon={FileTextIcon} />
                {brief.draft.split("\n")[0].slice(0, 160)}
              </Button>
            )}
            {(brief.hold || (agent && brief.limits)) && (
              <div className="request-limit">
                <Icon icon={ShieldCheckIcon} />
                {[brief.hold, agent && brief.limits]
                  .filter(Boolean)
                  .join(" · ")}
              </div>
            )}
            {work && !terminal && !assigned && !brief.inboxThread && (
              <p>Open Manage agents to verify access to this Inbox.</p>
            )}
            {work && review && !agent && (
              <OwnerReview
                key={review.id + work.version}
                work={work}
                review={review}
                send={send}
                disabled={busy || !writable || state.ownerReviewVersion !== 1}
              />
            )}
            <div className="request-actions">
              {agent ? (
                <>
                  <Button onClick={() => open("Agent payload")}>
                    <Icon icon={CodeXmlIcon} />
                    View payload
                  </Button>
                </>
              ) : (
                <>
                  {(!work || terminal) &&
                    available &&
                    activeWorkers.available && (
                      <Button
                        variant="primary"
                        onClick={() => open("Assign agent")}
                        disabled={busy}
                      >
                        {!work && suggested
                          ? "Assign to " + suggested.name
                          : "Start work"}
                        <Icon icon={ArrowRightIcon} />
                      </Button>
                    )}
                  {waiting &&
                    !review &&
                    options.map((choice) => (
                      <Button
                        key={choice}
                        variant={
                          choice === prompt?.recommended
                            ? "primary"
                            : "secondary"
                        }
                        disabled={!writable || busy}
                        onClick={() => open({ choice })}
                      >
                        <span>{choice}</span>
                      </Button>
                    ))}
                  {waiting &&
                    !review &&
                    (!options.length || prompt?.kind === "url") && (
                      <Button
                        variant="primary"
                        disabled={!writable || busy}
                        onClick={() => open({})}
                      >
                        {prompt?.kind === "url"
                          ? "Add issue link"
                          : "Answer privately"}
                        <Icon icon={ArrowRightIcon} />
                      </Button>
                    )}
                  {work?.decisionOnly && (
                    <Button disabled={busy} onClick={() => open("Cancel work")}>
                      Cancel work
                    </Button>
                  )}
                  {recovery && (
                    <Button
                      disabled={!writable || busy}
                      onClick={() => send(recovery)}
                    >
                      {recovery.action === "resumeWorker"
                        ? "Continue session"
                        : "Retry work"}
                    </Button>
                  )}
                </>
              )}
            </div>
          </section>
          {error && !panel && (
            <p role="alert">
              {error}{" "}
              {refreshFailed && (
                <Button size="sm" onClick={refresh}>
                  Try again
                </Button>
              )}
            </p>
          )}
          {waiting && !agent && !review && (
            <small>Your answer stays in this private request.</small>
          )}
          {work?.routing && !agent && <AgentApprovals work={work} />}
          {agent && <Checkpoint work={work} target={target} />}
          {!work?.decisionOnly && (
            <RequestLinks state={state} open={open} collapsed={collapsed} />
          )}
        </article>
      </div>
      {!work?.decisionOnly && (
        <footer className="request-footer">
          {agent ? (
            <div className="request-scope">
              <Icon icon={ShieldCheckIcon} />
              <span title={target}>
                {!work?.routing && "Read only · "}Scoped to {target}
              </span>
            </div>
          ) : work && !terminal ? (
            <form
              className="request-note"
              onSubmit={(event) => {
                event.preventDefault();
                if (note.trim() && writable)
                  send({ action: "edit", note: note.trim() });
              }}
            >
              <Icon icon={MessageSquareIcon} />
              <input
                aria-label="Private note"
                placeholder="Add a private note…"
                maxLength={2000}
                value={note}
                disabled={busy || !writable}
                onChange={(event) => setNote(event.target.value)}
              />
              <IconButton
                type="submit"
                icon={ArrowUpIcon}
                aria-label="Add private note"
                size="sm"
                variant="primary"
                disabled={!note.trim() || busy || !writable}
              />
            </form>
          ) : (
            <span />
          )}
          <SegmentedControl
            className="request-perspective"
            label="Request perspective"
            value={agent ? "agent" : "owner"}
            options={[
              {
                value: "owner",
                label: (
                  <>
                    <Icon icon={UserIcon} size="sm" />
                    Your view
                  </>
                ),
              },
              {
                value: "agent",
                label: (
                  <>
                    <Icon icon={CodeXmlIcon} size="sm" />
                    Agent view
                  </>
                ),
              },
            ]}
            onChange={(value) => setAgent(value === "agent")}
          />
        </footer>
      )}
      {panel && (
        <RequestPanel
          key={typeof panel === "string" ? panel : "answer"}
          panel={panel}
          state={state}
          message={message}
          messages={messages}
          busy={busy || staleEditor}
          staleEditor={staleEditor}
          writable={writable}
          agent={agent}
          error={error}
          refreshFailed={refreshFailed}
          refresh={refresh}
          send={send}
          source={source}
          close={() => {
            if (!mutation.isPending) setPanel(undefined);
          }}
          open={open}
        />
      )}
    </section>
  );
}
