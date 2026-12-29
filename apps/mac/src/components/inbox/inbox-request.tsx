import {
  ArrowRightIcon,
  ArrowUpIcon,
  BoxIcon,
  CheckCheckIcon,
  ChevronRightIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleIcon,
  CirclePauseIcon,
  CodeXmlIcon,
  FileCheckIcon,
  FileTextIcon,
  GitPullRequestIcon,
  HistoryIcon,
  MessageSquareIcon,
  PanelRightIcon,
  ShieldCheckIcon,
  WorkflowIcon,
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
  Activity,
  Fact,
  RequestPanel,
  defaultSteps,
  newestFirst,
  requestTime,
  type Change,
  type Panel,
} from "./inbox-request-panels.js";
import { AgentRows, Delivery } from "./inbox-agents.js";
import {
  availableAgents,
  currentDelivery,
  assignmentLabel,
  executionProgress,
  stepAttribution,
} from "./inbox-routing.js";
import {
  statusLabels,
  type Step,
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
                item.error ||
                item.summary ||
                item.goal}
            </span>
          </span>
          {item.brief?.total != null && (
            <small>
              {item.brief.completed} of {item.brief.total}
            </small>
          )}
          <span className="request-status">
            {group(item) === "Needs you"
              ? "Needs you"
              : statusLabels[item.status]}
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
  hint: ReactNode;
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

function Rail({
  work,
  open,
  target,
}: {
  work?: Work;
  open: (panel: Panel) => void;
  target: string;
}) {
  const brief = work?.brief;
  const steps: Step[] =
    brief?.steps ??
    defaultSteps.map((label) => ({
      label,
      id: label,
      status: "pending" as const,
    }));
  const decisions = brief?.decisions ?? [];
  const completed = steps.filter((step) => step.status === "done").length;
  const threads = 1 + (brief?.linked?.length ?? 0);
  return (
    <aside className="request-rail" aria-label="Request details">
      <div className="request-block">
        <SectionLink
          label="Progress"
          hint={completed + " of " + steps.length}
          click={() => open("Progress")}
        />
        <div className="request-bar" aria-hidden>
          {steps.map((step) => (
            <span key={step.id} data-done={step.status === "done"} />
          ))}
        </div>
        {steps.map((step) => (
          <Button
            className="request-step"
            key={step.id}
            data-done={step.status === "done"}
            title={step.status}
            onClick={() => open("Progress")}
          >
            <Icon
              icon={
                {
                  active: CircleDashedIcon,
                  pending: CircleIcon,
                  done: CircleCheckIcon,
                  blocked: CirclePauseIcon,
                }[step.status] ?? CircleIcon
              }
              size="sm"
            />
            <span>
              {step.label}
              <small className="request-performer">
                {stepAttribution(work, step)}
              </small>
            </span>
          </Button>
        ))}
      </div>
      <div className="request-block">
        <SectionLink
          label="Decisions"
          hint={decisions.length}
          click={() => open("Decisions")}
        />
        {!decisions.length && <small>Decisions will appear here.</small>}
        {newestFirst(decisions.slice(-3)).map((item) => (
          <Button
            key={item.id}
            className="request-resource"
            onClick={() => open("Decisions")}
          >
            <Icon icon={CheckCheckIcon} size="sm" />
            {item.replacedBy || item.outdated ? (
              <s>{item.answer}</s>
            ) : (
              item.answer
            )}
          </Button>
        ))}
      </div>
      <div className="request-block">
        <h3>Context</h3>
        <Button
          className="request-resource"
          onClick={() => open("Request brief")}
          title="Request brief"
        >
          <Icon icon={GitPullRequestIcon} size="sm" />
          {target}
          {brief?.revision && <code>{brief.revision}</code>}
        </Button>
        <Button
          className="request-resource"
          onClick={() => open("Test evidence")}
        >
          <Icon icon={FileCheckIcon} size="sm" />
          Test evidence
        </Button>
        {brief?.draft && (
          <Button
            className="request-resource"
            onClick={() => open("Issue draft")}
          >
            <Icon icon={FileTextIcon} size="sm" />
            Issue draft
          </Button>
        )}
        {decisions.some(
          (item) =>
            item.prompt?.kind === "url" && !item.replacedBy && !item.outdated,
        ) && (
          <Button
            className="request-resource"
            onClick={() => open("Issue link")}
          >
            <Icon icon={FileTextIcon} size="sm" />
            Issue link
          </Button>
        )}
        <Button
          className="request-resource"
          onClick={() => open("Source threads")}
        >
          <Icon icon={HistoryIcon} size="sm" />
          {threads > 1 ? threads + " linked threads" : "Source thread"}
          <small>{brief?.activity?.length ?? 0}</small>
        </Button>
      </div>
    </aside>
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

const promptLabels = {
  decision: "Decision needed",
  input: "Input needed",
  url: "Link needed",
  event: "Waiting for an event",
  access: "Access required",
};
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
        ? {
            ...change,
            ...(state.dispatchVersion === 1 && {
              dispatchVersion: 1,
              agentVersion: 1,
            }),
            expectedRevision: message.revision,
          }
        : { ...change, workId: work?.id, version: work?.version };
    submit(body, () => {
      setPanel(undefined);
      if (change.action === "edit" && change.note) setNote("");
    });
  };
  const error = staleEditor
    ? "The request changed. Copy your draft, then reopen it to review the latest version."
    : refreshFailed
      ? "Couldn’t refresh private work."
      : mutation.isError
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
  const progress = executionProgress(work, state.executors);
  const review = work?.status === "waiting" ? brief.ownerReview : undefined;
  const pending = work?.assignments?.find((item) => item.status === "waiting");
  const available =
    message.status === "open" ||
    (message.status === "claimed" && message.claimedByYou);
  const writable = Boolean(
    work && assigned && available && work.status !== "cancelled",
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
  const threads = (brief.linked?.length ?? 0) + 1;
  const delivery = currentDelivery(work);
  const status = !work
    ? "New request"
    : prompt?.kind === "event"
      ? "Waiting for event"
      : waiting
        ? agent
          ? "Waiting for you"
          : "Needs you"
        : delivery?.status === "running" && delivery.phase
          ? assignmentLabel(delivery)
          : brief.operation === "resume" && !terminal
            ? "Resuming"
            : statusLabels[work.status];
  const kicker = agent
    ? waiting
      ? "Waiting on you"
      : "Next operation"
    : !work
      ? "Suggested assignment"
      : waiting
        ? promptLabels[prompt?.kind ?? "decision"]
        : terminal
          ? status
          : work.workerName;
  const title = !work
    ? message.title
    : waiting || prompt?.kind === "event"
      ? (review ? "Review the tested changes" : prompt?.title) ||
        work.question ||
        "Your answer is needed"
      : finished
        ? work?.routing
          ? "Work complete"
          : "Review complete"
        : delivery?.status === "running" && delivery.phase
          ? assignmentLabel(delivery)
          : brief.operation === "resume" && !terminal
            ? "A new run picks up the same request"
            : brief.steps?.find((step) => step.status === "active")?.label ||
              status;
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
      <Button
        size="sm"
        className="request-history"
        onClick={() => open("Activity")}
      >
        <Icon icon={HistoryIcon} size="sm" />
        <span>Activity {brief.activity?.length ?? 0}</span>
      </Button>
      <IconButton
        icon={InboxRefreshIcon}
        size="sm"
        variant="tertiary"
        aria-label="Refresh Inbox"
        onClick={refresh}
      />
      <IconButton
        icon={PanelRightIcon}
        size="sm"
        variant="tertiary"
        aria-label="Request details"
        aria-expanded={!collapsed}
        onClick={toggle}
      />
    </div>
  );
  return (
    <section
      className="inbox-request"
      aria-label="Private agent work"
      data-collapsed={collapsed}
      data-routing={work?.routing}
    >
      {headerActions ? createPortal(header, headerActions) : header}
      <nav className="request-navigation" aria-label="Request navigation">
        <div className="request-breadcrumb">
          <Button
            ref={backButton}
            aria-label="Back to Inbox"
            size="sm"
            onClick={back}
          >
            Inbox
          </Button>
          <Icon icon={ChevronRightIcon} size="sm" />
          <span aria-current="page" title={message.title} dir="auto">
            {message.title}
          </span>
        </div>
        <time dateTime={work?.updatedAt || message.createdAt}>
          {requestTime(work?.updatedAt || message.createdAt)}
        </time>
      </nav>
      <div className="request-body">
        <article className="request-main">
          <header className="request-heading">
            <div className="request-meta">
              <Button
                className="request-link"
                title="Request brief"
                onClick={() => open("Request brief")}
              >
                <Icon icon={GitPullRequestIcon} size="sm" />
                {work?.routing ? (
                  <span className="request-caption">{target}</span>
                ) : (
                  target
                )}
              </Button>{" "}
              ·
              <Icon
                icon={message.projectId ? InboxTeamIcon : InboxPrivateIcon}
                size="sm"
              />
              {message.projectId
                ? work?.routing
                  ? message.projectName || "Team"
                  : "Team"
                : "Only me"}
              <span className="request-status" role="status">
                {status}
              </span>
            </div>
            <h1>{message.title}</h1>
            <div className="request-meta">
              {!agent && work?.routing === "coordinated" ? (
                <>
                  <Icon icon={WorkflowIcon} size="sm" /> Coordinated by{" "}
                  {work.workerName}
                  {pending &&
                    " · " + pending.name + " is waiting for your decision"}
                </>
              ) : (
                <>
                  <span className="request-avatar" data-agent={!agent}>
                    {agent ? "Y" : <Icon icon={BoxIcon} size="sm" />}
                  </span>
                  {agent
                    ? "You"
                    : work?.workerName ||
                      (suggested
                        ? suggested.name + " suggested"
                        : "Choose an agent")}{" "}
                  ·{" "}
                  {agent
                    ? "Request owner"
                    : message.projectName || "Private request"}
                </>
              )}
              {threads > 1 && (
                <>
                  {" "}
                  ·{" "}
                  <Button
                    className="request-link"
                    onClick={() => open("Source threads")}
                  >
                    {threads} threads
                  </Button>
                </>
              )}
            </div>
          </header>
          <section className="request-action">
            <div className="request-kicker">
              <Icon
                icon={
                  agent ? CodeXmlIcon : waiting ? MessageSquareIcon : BoxIcon
                }
                size="sm"
              />
              {kicker}
              {!agent && waiting && pending && " · " + pending.name}
            </div>
            <h2>{title}</h2>
            <p>{description}</p>
            {work?.error && <p role="alert">{work.error}</p>}
            {work && state.dispatchVersion === 1 && (
              <Delivery work={work} projectId={message.projectId} />
            )}
            {progress && <small>{progress}</small>}
            {!progress &&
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
            {work && !terminal && !assigned && (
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
                  <Button variant="primary" onClick={() => setAgent(false)}>
                    {waiting ? "See your next step" : "Your view"}
                    <Icon icon={ArrowRightIcon} />
                  </Button>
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
                          : state.dispatchVersion === 1
                            ? "Assign agent"
                            : "Start work"}
                        <Icon icon={ArrowRightIcon} />
                      </Button>
                    )}
                  {waiting &&
                    !review &&
                    options.map((choice, index) => (
                      <Button
                        key={choice}
                        variant={index === 0 ? "primary" : "secondary"}
                        disabled={!writable || busy}
                        onClick={() => open({ choice })}
                      >
                        {work?.routing ? (
                          <span className="request-caption">{choice}</span>
                        ) : (
                          choice
                        )}
                        {index === 0 && <Icon icon={ArrowRightIcon} />}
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
                  {delivery?.retryBlocked &&
                    (work?.status === "attention" ||
                      work?.status === "blocked") && (
                      <p role="alert">
                        Delivery is uncertain. Check the original session before
                        taking any further action.
                      </p>
                    )}
                  {!delivery?.retryBlocked &&
                    (work?.status === "attention" ||
                      work?.status === "blocked") && (
                      <Button
                        disabled={!writable || busy}
                        onClick={() => send({ action: "retry" })}
                      >
                        Retry work
                      </Button>
                    )}
                  {work && !waiting && !terminal && (
                    <Button onClick={() => setAgent(true)}>
                      <span className="request-caption">
                        See agent’s next step
                      </span>
                      <Icon icon={ArrowRightIcon} />
                    </Button>
                  )}
                  {(!work || terminal) && (
                    <Button
                      onClick={() =>
                        open(finished ? "Test evidence" : "Request brief")
                      }
                    >
                      {finished ? "Review evidence" : "See brief"}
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
          {work?.routing && (
            <section className="request-updates">
              <SectionLink
                label="Agents"
                hint="Details"
                click={() => open("Agents")}
              />
              <AgentRows work={work} state={state} owner={!agent} />
            </section>
          )}
          {agent ? (
            <Checkpoint work={work} target={target} />
          ) : work ? (
            <section className="request-updates">
              <SectionLink
                label="Recent activity"
                hint="View history"
                click={() => open("Activity")}
              />
              <Activity brief={brief} recent />
            </section>
          ) : (
            <section className="request-updates">
              <SectionLink
                label="Request details"
                hint="Source"
                click={() => open("Source threads")}
              />
              <Fact label="Source">
                {message.authorName} · {message.projectName || "Only me"}
              </Fact>
              <Fact label="Return to">You · This request</Fact>
            </section>
          )}
        </article>
        {!collapsed && <Rail work={work} open={open} target={target} />}
      </div>
      <footer className="request-footer">
        {agent ? (
          <div className="request-scope">
            <Icon icon={ShieldCheckIcon} />
            <span title={target}>
              {!work?.routing && "Read only · "}Scoped to {target}
            </span>
            <Button
              variant="tertiary"
              size="sm"
              onClick={() => open("Decisions")}
            >
              Decision log
            </Button>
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
          <Button onClick={() => source(message.id)}>Open source thread</Button>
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
