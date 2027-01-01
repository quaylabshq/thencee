import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  ChevronRightIcon,
  FolderIcon,
  MoonIcon,
  PanelRightIcon,
  SunIcon,
  UsersIcon,
} from "lucide-react";
import { useElementWidth } from "../../hooks/use-element-width.js";
import {
  useFluidHover,
  useRegisterFluidHoverItem,
} from "../../hooks/use-fluid-hover.js";
import { CollectionSkeleton } from "../library/collection-skeleton.js";
import { Button } from "../ui/button.js";
import { EmptyState } from "../ui/empty-state.js";
import { FluidHoverHighlight } from "../ui/fluid-hover-highlight.js";
import { Icon } from "../ui/icon.js";
import { IconButton } from "../ui/icon-button.js";
import { LoadingRegion } from "../ui/loading-region.js";
import {
  SegmentedControl,
  type SegmentedOption,
} from "../ui/segmented-control.js";
import { useToasts } from "../ui/toasts.js";
import { UpdatedTime } from "../ui/updated-time.js";
import type { Project } from "../../types.js";
import { availableAgents } from "./inbox-routing.js";
import { LocalAgents, LocalAgentSetup, useLocalAgents } from "./inbox-local.js";
import { InboxAgentMenu, InboxAssigneeMenu } from "./inbox-agent-menu.js";
import { WorkerSetup, useInboxWorkers, type Work } from "./inbox-work.js";
import { InboxRequest, hasLocalApproval, workGroup } from "./inbox-request.js";
import { boardRows, BoardStatus, InboxBoardList } from "./inbox-board.js";
import { InboxAgentWorkload } from "./inbox-agent-workload.js";
import { InboxBoardAssign } from "./inbox-board-assign.js";
import { InboxComposer } from "./inbox-composer.js";
import { useFeatureFlags, useFlagExposure } from "../platform/feature-flags.js";
import { InboxEntryContent } from "./inbox-entry-content.js";
import {
  InboxAvatar,
  InboxReplyComposer,
  InboxSender,
  inboxSenderName,
  InboxSourceMark,
  InboxThread,
} from "./inbox-thread.js";
import {
  InboxCloseIcon,
  InboxComposeIcon,
  InboxPrivateIcon,
  InboxRefreshIcon,
  InboxTeamIcon,
  InboxTrayIcon,
} from "./inbox-icons.js";
import {
  inboxAccessLost,
  inboxFailure,
  useInbox,
  useInboxMessage,
  useInboxReplies,
  useRefreshInbox,
  useUpdateInboxMessage,
  type InboxAccount,
  type InboxAction,
  type InboxFilter,
  type InboxMessage,
  type InboxStatus,
} from "./use-inbox.js";
import "./inbox.css";
import "./inbox-board.css";

const READING_PANE_MIN_WIDTH = 800;
const THREAD_DETAILS_MIN_WIDTH = 640;

const filterOptions: SegmentedOption<InboxFilter>[] = [
  { value: "open", label: "Open" },
  { value: "all", label: "All" },
  { value: "claimed", label: "Assigned" },
  { value: "done", label: "Done" },
];
const statusLabel: Record<InboxStatus, string> = {
  open: "Open",
  claimed: "Assigned",
  done: "Done",
};

function MessageScope({
  message,
  board = false,
}: {
  message: InboxMessage;
  board?: boolean;
}) {
  const label = message.projectId
    ? `Team · ${message.projectName ?? "Project"}`
    : "Only me";
  return (
    <span
      className="inbox-scope"
      title={label}
      data-scope={message.projectId ? "team" : "private"}
    >
      <Icon
        icon={
          message.projectId
            ? board
              ? FolderIcon
              : InboxTeamIcon
            : InboxPrivateIcon
        }
        size="sm"
      />
      {board && message.projectId ? (
        <>
          <span>{message.projectName ?? "Project"}</span>
          <Icon icon={ChevronRightIcon} size="sm" />
          <span>Team conversation</span>
        </>
      ) : (
        <span>{label}</span>
      )}
    </span>
  );
}

const InboxMessageRow = memo(function InboxMessageRow({
  message,
  index,
  register,
  selected,
  now,
  onRead,
}: {
  message: InboxMessage;
  index: number;
  register: ReturnType<typeof useFluidHover>["registerItem"];
  selected: boolean;
  now: Date;
  onRead: (id: string) => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  useRegisterFluidHoverItem(register, index, ref);
  const sender = inboxSenderName(
    message.authorName,
    message.sourceAgent,
    message.sourceAgentName,
  );
  return (
    <li>
      <button
        ref={ref}
        id={`inbox-message-${message.id}`}
        type="button"
        className="inbox-row"
        aria-current={selected || undefined}
        onClick={() => onRead(message.id)}
      >
        <span className="inbox-row-heading">
          <InboxSourceMark sourceAgent={message.sourceAgent} />
          <span className="inbox-row-title" title={message.title}>
            {message.title}
          </span>
        </span>
        <span className="inbox-row-meta">
          <MessageScope message={message} />
          <span className="inbox-row-status" data-status={message.status}>
            {statusLabel[message.status]}
          </span>
          <UpdatedTime
            value={message.lastActivityAt ?? message.createdAt}
            now={now}
          />
        </span>
        {message.assignedAgentName && (
          <span className="inbox-row-attribution">
            <span>
              Sent by <bdi>{sender}</bdi>
            </span>
            <span>
              Assigned to <bdi>{message.assignedAgentName}</bdi>
            </span>
          </span>
        )}
      </button>
    </li>
  );
});

const InboxList = memo(function InboxList({
  messages,
  selectedId,
  updatedAt,
  onRead,
}: {
  messages: InboxMessage[];
  selectedId: string | null;
  updatedAt: number;
  onRead: (id: string) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const hover = useFluidHover(ref, { axis: "y" });
  const now = useMemo(() => new Date(updatedAt), [updatedAt]);
  return (
    <div className="inbox-list" ref={ref} {...hover.handlers}>
      <FluidHoverHighlight hover={hover} className="inbox-highlight" />
      <ul aria-label="Inbox messages">
        {messages.map((message, index) => (
          <InboxMessageRow
            key={message.id}
            message={message}
            index={index}
            register={hover.registerItem}
            selected={selectedId === message.id}
            now={now}
            onRead={onRead}
          />
        ))}
      </ul>
    </div>
  );
});

function InboxLoading({ title, id }: { title: string; id: string }) {
  return (
    <LoadingRegion
      id={id}
      label={title}
      loading
      skeleton={<CollectionSkeleton />}
    >
      <div />
    </LoadingRegion>
  );
}

function MessageReader({
  account,
  id,
  request,
  focused,
  showDetails,
  refreshing,
  imagesSupported,
  onBack,
  onRefresh,
}: {
  account: InboxAccount;
  id: string;
  request?: {
    decisionOnly: boolean;
    messages: InboxMessage[];
    source: (id: string) => void;
    showPanel: boolean;
    onClosePanel: () => void;
    onShowPanel: () => void;
    onWorkload: () => void;
    onLegacyWork?: (work: Work | null) => void;
  };
  focused: boolean;
  showDetails: boolean;
  refreshing: boolean;
  imagesSupported: boolean;
  onBack: () => void;
  onRefresh: () => void;
}) {
  const decisionOnly = request?.decisionOnly === true;
  const messageQuery = useInboxMessage(account, id, !decisionOnly);
  const mutation = useUpdateInboxMessage(account, id);
  const message = decisionOnly ? undefined : messageQuery.data;
  const rootUnavailable = inboxAccessLost(messageQuery.error);
  const threadsSupported = message?.replyCount !== undefined;
  const replies = useInboxReplies(
    account,
    id,
    threadsSupported && !rootUnavailable,
  );
  const gone =
    rootUnavailable || (threadsSupported && inboxAccessLost(replies.error));
  const pending = messageQuery.isFetching && !messageQuery.isFetchedAfterMount;
  const readable = !pending && !gone ? message : undefined;
  const details = useInboxWorkers(
    account,
    decisionOnly || Boolean(request && readable),
    id,
  );
  const work = details.data?.work;
  const onLegacyWork = request?.onLegacyWork;
  useEffect(() => {
    if (!onLegacyWork) return;
    if (!work || details.isError || !readable || work.decisionOnly) {
      onLegacyWork(null);
      return;
    }
    onLegacyWork({
      ...work,
      messageId: id,
      title: work.title || readable.title,
      updatedAt:
        work.updatedAt || readable.lastActivityAt || readable.createdAt,
    });
  }, [onLegacyWork, work, details.isError, readable, id]);
  const context = details.data?.decisionContext;
  const restricted = decisionOnly || work?.decisionOnly === true;
  const privateMessage = restricted
    ? work?.decisionOnly && context?.id === id && !details.isError
      ? {
          ...context,
          title: work.title,
          createdAt: work.updatedAt,
          projectName: null,
          claimedByName: null,
          authorName: "",
          preview: "",
          body: "",
        }
      : undefined
    : readable;
  const handoffScope = {
    ...account,
    projectId: readable?.projectId ?? undefined,
  };
  const agentThread = !!request;
  const available =
    details.data && readable
      ? availableAgents(details.data, readable.projectId).available
      : false;
  const combinedPicker = agentThread && !!readable?.assignableAgents?.length;
  const privateAssignable =
    agentThread &&
    available &&
    !restricted &&
    (!work || work.status === "finished" || work.status === "cancelled") &&
    !!readable &&
    (readable.status === "open" ||
      (readable.status === "claimed" && readable.claimedByYou));
  const canClaim = Boolean(
    !combinedPicker && handoffScope.projectId && readable?.status === "open",
  );
  const handoffVariant = useFeatureFlags(
    handoffScope,
    canClaim,
  ).inbox_handoff_cta;
  useFlagExposure(handoffScope, "inbox_handoff_cta", handoffVariant, canClaim);
  const showContext = showDetails && !agentThread;
  const [assignOpen, setAssignOpen] = useState(false);
  const local = useLocalAgents();
  const approval = work
    ? hasLocalApproval(work, local?.data?.executors)
    : false;
  const metadata = readable?.metadata;
  const hasMetadata = metadata && Object.keys(metadata).length > 0;
  const subject = useId();
  const back = useRef<HTMLButtonElement>(null);
  const threadRefresh = useRef<HTMLButtonElement>(null);
  const actions = useRef<HTMLDivElement>(null);
  const status = useRef<HTMLSpanElement>(null);
  const restoreActionFocus = useRef(false);
  useLayoutEffect(() => back.current?.focus(), []);
  useLayoutEffect(() => {
    const active = document.activeElement;
    if (
      active === document.body ||
      (focused
        ? active?.closest(".inbox-list-pane, .inbox-toolbar, .inbox-board-list")
        : active === threadRefresh.current)
    ) {
      if (focused || !agentThread) back.current?.focus();
    }
  }, [focused, agentThread]);
  useEffect(() => {
    if (!restoreActionFocus.current || mutation.isPending) return;
    restoreActionFocus.current = false;
    if (document.activeElement !== document.body) return;
    (actions.current?.querySelector("button") ?? status.current)?.focus();
  }, [mutation.isPending]);
  const change = (input: InboxAction) => {
    if (!message || mutation.isPending) return;
    if (input.action === "assign" || agentThread) status.current?.focus();
    restoreActionFocus.current = Boolean(
      actions.current?.contains(document.activeElement),
    );
    mutation.mutate({ ...input, expectedRevision: message.revision });
  };
  const assignableAgents = message?.assignableAgents ?? [];
  const agentUnavailable =
    mutation.variables?.action === "assign" &&
    inboxFailure(mutation.error, "unavailable");
  const privateRequest =
    request && privateMessage && details.data ? (
      <InboxRequest
        visible={request.showPanel}
        account={account}
        message={privateMessage}
        messages={request.messages}
        state={details.data}
        refreshFailed={details.isError}
        refresh={onRefresh}
        source={request.source}
        onClose={request.onClosePanel}
        onWorkload={request.onWorkload}
        onAssign={() => setAssignOpen(true)}
      />
    ) : request?.showPanel ? (
      <aside className="inbox-board-empty-panel" aria-label="Work progress">
        <div className="inbox-board-panel-heading">
          <strong>Work progress</strong>
          <IconButton
            icon={PanelRightIcon}
            size="sm"
            variant="tertiary"
            aria-label="Close progress panel"
            onClick={request.onClosePanel}
          />
        </div>
        {details.isPending && (pending || restricted || readable) ? (
          <InboxLoading title="Loading work progress" id="inbox-request" />
        ) : (
          <EmptyState
            size="compact"
            title={
              details.isError
                ? "Couldn’t load work progress"
                : "Work progress unavailable"
            }
            description="Refresh to check your access to this work."
            actions={
              <Button size="sm" onClick={onRefresh}>
                Try again
              </Button>
            }
          />
        )}
      </aside>
    ) : null;
  if (restricted && request) {
    return (
      <>
        <section
          className="inbox-reader-pane"
          aria-label="Reading pane"
          data-agent-thread
        >
          <div className="inbox-reader-header">
            <header className="inbox-reader-frame inbox-reader-heading">
              <div className="inbox-reader-topline">
                {focused && (
                  <Button size="sm" variant="tertiary" onClick={onBack}>
                    Back to Inbox
                  </Button>
                )}
                <span className="inbox-scope">
                  <Icon icon={InboxPrivateIcon} size="sm" />
                  Private
                </span>
                {privateMessage && <BoardStatus work={work} />}
              </div>
              {privateMessage && (
                <div className="inbox-reader-subject">
                  <h2>{privateMessage.title}</h2>
                </div>
              )}
            </header>
          </div>
          {details.isPending ? (
            <InboxLoading
              title="Loading private decision"
              id="inbox-decision"
            />
          ) : (
            <EmptyState
              size="compact"
              title={
                privateMessage ? "Private decision" : "Decision unavailable"
              }
              description={
                privateMessage
                  ? "Only the decision shared with you is available. Review it in the progress panel."
                  : "Refresh to check your access to this decision."
              }
              actions={
                <Button
                  size="sm"
                  onClick={privateMessage ? request.onShowPanel : onRefresh}
                >
                  {privateMessage ? "Review decision" : "Refresh Inbox"}
                </Button>
              }
            />
          )}
        </section>
        {privateRequest}
      </>
    );
  }
  const thread = (
    <section
      className="inbox-reader-pane"
      aria-label="Reading pane"
      data-agent-thread={agentThread || undefined}
    >
      <div className="inbox-reader-header">
        <header className="inbox-reader-frame inbox-reader-heading">
          <div className="inbox-reader-topline">
            <Button
              hidden={agentThread && !focused}
              className={
                focused
                  ? "inbox-reader-back"
                  : "th-button--icon inbox-reader-back"
              }
              ref={back}
              size="sm"
              variant="tertiary"
              aria-label="Back to Inbox"
              title="Back to Inbox"
              onClick={onBack}
            >
              {focused ? (
                "Back to Inbox"
              ) : (
                <Icon icon={InboxCloseIcon} size="sm" />
              )}
            </Button>
            {readable && (
              <MessageScope message={readable} board={agentThread} />
            )}
            {agentThread && readable && (
              <span
                ref={status}
                tabIndex={-1}
                className="inbox-board-reader-status"
              >
                <BoardStatus
                  message={readable}
                  work={work}
                  approval={approval}
                />
              </span>
            )}
            {request && readable && (
              <Button
                size="sm"
                aria-expanded={request.showPanel}
                onClick={request.onShowPanel}
              >
                <Icon icon={PanelRightIcon} size="sm" />
                {work && workGroup(work, approval) === "Needs you"
                  ? "Review decision"
                  : "Work details"}
              </Button>
            )}
            <IconButton
              ref={threadRefresh}
              className="inbox-reader-refresh"
              icon={InboxRefreshIcon}
              size="sm"
              variant="tertiary"
              aria-label="Refresh Inbox"
              title="Refresh Inbox"
              hidden={!focused || agentThread}
              disabled={refreshing}
              onClick={onRefresh}
            />
          </div>
          {readable && (
            <>
              <div className="inbox-reader-subject">
                <h2 id={subject} title={readable.title}>
                  {readable.title}
                </h2>
                {!agentThread && (
                  <span
                    ref={status}
                    className="inbox-row-status"
                    data-status={readable.status}
                    role="status"
                    tabIndex={-1}
                  >
                    {statusLabel[readable.status]}
                  </span>
                )}
              </div>
              <div ref={actions} className="inbox-reader-actions">
                {readable.status === "open" && !combinedPicker && (
                  <Button
                    size="sm"
                    variant={
                      handoffVariant === "treatment" ? "primary" : "secondary"
                    }
                    disabled={mutation.isPending}
                    onClick={() => change({ action: "claim" })}
                  >
                    Assign to me
                  </Button>
                )}
                {agentThread &&
                  ((readable.status === "open" &&
                    assignableAgents.length > 0) ||
                    privateAssignable) && (
                    <Button
                      size="sm"
                      disabled={mutation.isPending}
                      onClick={() => setAssignOpen(true)}
                    >
                      <Icon icon={UsersIcon} size="sm" /> Assign
                    </Button>
                  )}
                {!agentThread &&
                  readable.status === "open" &&
                  assignableAgents.length > 0 && (
                    <InboxAgentMenu
                      agents={assignableAgents}
                      disabled={mutation.isPending}
                      onAssign={(agentConnectionId) =>
                        change({ action: "assign", agentConnectionId })
                      }
                    />
                  )}
                {agentThread &&
                  combinedPicker &&
                  readable.status === "open" && (
                    <Button
                      size="sm"
                      disabled={mutation.isPending}
                      onClick={() => change({ action: "claim" })}
                    >
                      Assign to me
                    </Button>
                  )}
                {readable.status === "claimed" && readable.claimedByYou && (
                  <>
                    {agentThread ? (
                      <InboxAssigneeMenu
                        name={readable.assignedAgentName || "you"}
                        disabled={mutation.isPending}
                        onRelease={() => change({ action: "release" })}
                      />
                    ) : (
                      <Button
                        size="sm"
                        disabled={mutation.isPending}
                        onClick={() => change({ action: "release" })}
                      >
                        Unassign
                      </Button>
                    )}
                    <Button
                      size="sm"
                      disabled={mutation.isPending}
                      onClick={() => change({ action: "complete" })}
                    >
                      {agentThread ? "Mark done" : "Mark complete"}
                    </Button>
                  </>
                )}
              </div>
              {mutation.isError && (
                <p className="inbox-action-error" role="alert">
                  {inboxFailure(mutation.error, "conflict")
                    ? "This message changed. The latest status is shown above."
                    : agentUnavailable
                      ? "That agent is no longer available."
                      : "Couldn’t update the message. Try again."}
                </p>
              )}
            </>
          )}
        </header>
      </div>
      <div
        className="inbox-reader-scroll"
        role="region"
        aria-label="Message and replies"
        tabIndex={0}
      >
        {pending ? (
          <InboxLoading title="Loading message" id="inbox-message" />
        ) : gone || !message ? (
          <EmptyState
            title={gone ? "Message unavailable" : "Couldn’t load message"}
            description={
              gone ? "It may no longer be shared with you." : undefined
            }
            announce
            actions={
              !gone && (
                <Button size="sm" onClick={() => void messageQuery.refetch()}>
                  Try again
                </Button>
              )
            }
          />
        ) : (
          <article
            className="inbox-reader-frame inbox-reader"
            aria-labelledby={subject}
            data-details={showContext || undefined}
          >
            {agentThread && (
              <div className="inbox-board-date">
                {new Date(message.createdAt).toLocaleDateString(undefined, {
                  month: "short",
                  day: "numeric",
                  year: "numeric",
                })}
              </div>
            )}
            <div className="inbox-post">
              <InboxAvatar
                name={message.author || message.authorName}
                sourceAgent={message.sourceAgent}
              />
              <div className="inbox-message-content">
                <p className="inbox-reader-meta">
                  <InboxSender
                    name={message.authorName}
                    author={message.author}
                    sourceAgent={message.sourceAgent}
                    sourceAgentName={message.sourceAgentName}
                    sourceAgentFromConnection={
                      message.sourceAgentFromConnection
                    }
                  />
                  <UpdatedTime value={message.createdAt} label="Sent" />
                  {agentThread &&
                  message.status === "claimed" &&
                  message.claimedByYou ? null : message.assignedAgentName ? (
                    <span>
                      Assigned to <bdi>{message.assignedAgentName}</bdi>
                    </span>
                  ) : (
                    message.status === "claimed" && (
                      <span>
                        {message.claimedByYou
                          ? "Assigned to you"
                          : `Assigned to ${message.claimedByName ?? "a team member"}`}
                      </span>
                    )
                  )}
                </p>
                <InboxEntryContent
                  account={account}
                  messageId={message.id}
                  body={message.body}
                  images={message.images}
                />
              </div>
            </div>
            {(showContext || hasMetadata) && (
              <aside
                className="inbox-thread-context"
                aria-label={
                  showContext || agentThread ? "Thread details" : undefined
                }
              >
                {showContext && (
                  <>
                    <h3>Thread details</h3>
                    <dl>
                      <div>
                        <dt>Destination</dt>
                        <dd>
                          {message.projectId
                            ? (message.projectName ?? "Project")
                            : "Only me"}
                        </dd>
                      </div>
                      <div>
                        <dt>Started by</dt>
                        <dd>
                          <bdi>
                            {inboxSenderName(
                              message.authorName,
                              message.sourceAgent,
                              message.sourceAgentName,
                            )}
                          </bdi>
                        </dd>
                      </div>
                    </dl>
                  </>
                )}
                {hasMetadata && (
                  <details className="inbox-details">
                    <summary>Metadata</summary>
                    <pre
                      className="inbox-metadata-json"
                      role={showContext || agentThread ? "region" : undefined}
                      aria-label={
                        showContext || agentThread
                          ? "Message metadata"
                          : undefined
                      }
                      tabIndex={showContext || agentThread ? 0 : undefined}
                    >
                      {JSON.stringify(metadata, null, 2)}
                    </pre>
                  </details>
                )}
              </aside>
            )}
            {threadsSupported && (
              <InboxThread
                compact={agentThread}
                board={agentThread}
                account={account}
                replyCount={message.replyCount ?? 0}
                replies={replies}
              />
            )}
          </article>
        )}
      </div>
      {!pending && !gone && threadsSupported && message && (
        <InboxReplyComposer
          account={account}
          messageId={message.id}
          compact={agentThread}
          board={agentThread}
          project={!!message.projectId}
          imagesSupported={imagesSupported}
          disabled={!replies.data}
        />
      )}
    </section>
  );
  return (
    <>
      {thread}
      {privateRequest}
      {assignOpen && readable && (
        <InboxBoardAssign
          account={account}
          message={readable}
          state={details.data ?? undefined}
          refreshFailed={details.isError}
          onClose={() => setAssignOpen(false)}
        />
      )}
    </>
  );
}

export function Inbox({
  account,
  projects,
  headerActions,
}: {
  account: InboxAccount;
  projects: Project[];
  headerActions: HTMLDivElement | null;
}) {
  const [workspace, width] = useElementWidth<HTMLDivElement>();
  const [filter, setFilter] = useState<InboxFilter>("open");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [panel, setPanel] = useState<"progress" | "agents" | "closed">(
    "closed",
  );
  const [light, setLight] = useState(false);
  const [legacyWork, setLegacyWork] = useState<Work | null>(null);
  const [composing, setComposing] = useState(false);
  const returnTo = useRef<string | null>(null);
  const refresh = useRef<HTMLButtonElement>(null);
  const refreshInbox = useRefreshInbox();
  const query = useInbox(account, filter);
  const destinations = query.data?.pages[0];
  // A message can reappear at a pagination boundary when the status filter changes.
  const messages = useMemo(
    () =>
      Array.from(
        new Map(
          query.data?.pages.flatMap((page) =>
            page.items.map((item) => [item.id, item] as const),
          ),
        ).values(),
      ),
    [query.data],
  );
  const panelTrigger = useRef<HTMLElement | null>(null);
  const openPanel = useCallback((next: "progress" | "agents") => {
    if (
      document.activeElement instanceof HTMLElement &&
      !document.activeElement.closest(".inbox-request, .inbox-agent-workload")
    ) {
      panelTrigger.current = document.activeElement;
    }
    setPanel(next);
  }, []);
  const closePanel = useCallback(() => {
    setPanel("closed");
    panelTrigger.current?.focus({ preventScroll: true });
    panelTrigger.current = null;
  }, []);
  useEffect(() => {
    const element = workspace.current;
    if (!element || panel === "closed") return;
    const escape = (event: KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        !(
          event.target instanceof Element &&
          event.target.closest("[role=dialog], [role=listbox], [role=menu]")
        )
      ) {
        event.preventDefault();
        closePanel();
      }
    };
    element.addEventListener("keydown", escape);
    return () => element.removeEventListener("keydown", escape);
  }, [closePanel, panel, workspace]);
  const readMessage = useCallback((id: string) => {
    returnTo.current = id;
    setSelectedId(id);
    setPanel("closed");
    panelTrigger.current = null;
  }, []);
  const { notify } = useToasts();
  const pending = query.isFetching && !query.isFetchedAfterMount;
  const unavailable = inboxFailure(query.error, "unsupported");
  const accessLost = inboxAccessLost(query.error);
  const canRead = !accessLost && !unavailable && !!destinations;
  const agents = useInboxWorkers(account, canRead);
  const workers =
    !accessLost &&
    !unavailable &&
    !inboxAccessLost(agents.error) &&
    agents.data;
  const showMessages =
    messages.length > 0 && !pending && !unavailable && !accessLost;
  const board = !!workers;
  useLayoutEffect(() => {
    if (!board || !light) return;
    const root = document.documentElement;
    const previous = root.dataset.theme;
    root.dataset.theme = "light";
    return () => {
      if (previous === undefined) delete root.dataset.theme;
      else root.dataset.theme = previous;
    };
  }, [board, light]);
  const visibleLegacyWork =
    legacyWork?.messageId === selectedId ? legacyWork : null;
  const boardWorkers = useMemo(() => {
    if (!workers) return undefined;
    if (workers.requests || !visibleLegacyWork) return workers;
    return { ...workers, requests: [visibleLegacyWork] };
  }, [workers, visibleLegacyWork]);
  const rows = useMemo(
    () => boardRows(messages, boardWorkers?.requests),
    [messages, boardWorkers],
  );
  const selectedRow = rows.find((row) => row.id === selectedId);
  const compact = width > 0 && width < (board ? 620 : READING_PANE_MIN_WIDTH);
  const compactAgents = width > 0 && width < 690;
  const showReader = selectedId !== null && !accessLost;
  useLayoutEffect(() => {
    if (!board || panel === "closed") return;
    const selector =
      panel === "agents"
        ? ".inbox-agent-workload"
        : ".inbox-request:not([hidden]), .inbox-board-empty-panel";
    workspace.current
      ?.querySelector<HTMLElement>(selector)
      ?.querySelector<HTMLElement>("button[aria-label^='Close']")
      ?.focus({ preventScroll: true });
  }, [board, panel, workspace]);
  const focused = compact && showReader;
  const showDetails = !board && focused && width >= THREAD_DETAILS_MIN_WIDTH;
  const canCompose =
    !pending &&
    !query.isError &&
    !!destinations &&
    (destinations.privateAvailable || destinations.projects.length > 0);
  useEffect(() => {
    if (board && filter !== "all") setFilter("all");
  }, [board, filter]);
  useEffect(() => {
    if (!selectedId && returnTo.current) {
      const previous = document.getElementById(
        `inbox-message-${returnTo.current}`,
      );
      (previous ?? refresh.current)?.focus();
      returnTo.current = null;
    }
  }, [selectedId]);
  const content = (
    <div
      className="inbox-content"
      data-layout={compact ? "focused" : "reading"}
      data-agent-board={board || undefined}
      data-panel={board ? panel : undefined}
    >
      {headerActions &&
        createPortal(
          <div className="inbox-reader-actions">
            {board ? (
              <>
                <Button
                  size="sm"
                  aria-label="Agent workload"
                  onClick={() => openPanel("agents")}
                >
                  <Icon icon={UsersIcon} />
                  {!compactAgents && " Agents"}
                </Button>
                <IconButton
                  ref={refresh}
                  icon={InboxRefreshIcon}
                  size="sm"
                  variant="tertiary"
                  aria-label="Refresh Inbox"
                  title="Refresh Inbox"
                  disabled={query.isFetching || accessLost}
                  onClick={refreshInbox}
                />
                <IconButton
                  icon={light ? MoonIcon : SunIcon}
                  size="sm"
                  variant="tertiary"
                  aria-label={
                    light ? "Use dark appearance" : "Use light appearance"
                  }
                  title={light ? "Use dark appearance" : "Use light appearance"}
                  onClick={() => setLight((current) => !current)}
                />
              </>
            ) : (
              <Button
                variant="primary"
                size="sm"
                aria-label="New message"
                title="New message"
                disabled={!canCompose}
                onClick={(event) => {
                  event.currentTarget.focus({ preventScroll: true });
                  setComposing(true);
                }}
              >
                <Icon icon={InboxComposeIcon} />
                {!compactAgents && " New message"}
              </Button>
            )}
          </div>,
          headerActions,
        )}
      <div ref={workspace} className="inbox-workspace">
        {board && panel !== "closed" && (
          <div
            className="inbox-panel-backdrop"
            aria-hidden="true"
            onClick={closePanel}
          />
        )}
        {boardWorkers ? (
          <InboxBoardList
            rows={rows}
            state={boardWorkers}
            projects={destinations?.projects ?? []}
            selectedId={selectedId}
            hidden={focused}
            canCompose={canCompose}
            onCompose={() => setComposing(true)}
            onRead={readMessage}
            refreshFailed={query.isRefetchError || agents.isError}
            onRefresh={refreshInbox}
            hasMore={query.hasNextPage}
            loadingMore={query.isFetchingNextPage}
            moreFailed={query.isFetchNextPageError}
            onMore={() => void query.fetchNextPage()}
          />
        ) : (
          <div className="inbox-list-pane" hidden={focused}>
            <div className="inbox-toolbar">
              <SegmentedControl
                label="Message status"
                className="inbox-status-filter"
                value={filter}
                options={filterOptions}
                onChange={(next) => {
                  if (next === filter) return;
                  returnTo.current = null;
                  setSelectedId(null);
                  setFilter(next);
                }}
                disabled={unavailable || accessLost}
              />
              <IconButton
                ref={refresh}
                icon={InboxRefreshIcon}
                size="sm"
                variant="tertiary"
                aria-label="Refresh Inbox"
                title="Refresh Inbox"
                disabled={query.isFetching || accessLost}
                onClick={refreshInbox}
              />
            </div>
            <div className="inbox-list-scroll">
              {pending ? (
                <InboxLoading title="Loading Inbox" id="inbox-list" />
              ) : query.isError &&
                (!messages.length || unavailable || accessLost) ? (
                <EmptyState
                  title={
                    unavailable
                      ? "Inbox unavailable on this service"
                      : "Couldn’t load Inbox"
                  }
                  description={
                    unavailable
                      ? "Update your Thencee service to use Inbox."
                      : undefined
                  }
                  announce
                  actions={
                    !accessLost &&
                    !unavailable && (
                      <Button size="sm" onClick={refreshInbox}>
                        Try again
                      </Button>
                    )
                  }
                />
              ) : messages.length === 0 ? (
                <EmptyState
                  icon={InboxTrayIcon}
                  title={
                    filter === "all"
                      ? "No messages yet"
                      : `No ${statusLabel[filter].toLowerCase()} messages`
                  }
                  description={
                    filter === "all"
                      ? "Send a message to leave a handoff for yourself or your team."
                      : undefined
                  }
                  announce
                />
              ) : (
                <>
                  {query.isRefetchError && (
                    <p role="alert" className="inbox-action-error">
                      Couldn’t refresh Inbox. Try again.
                    </p>
                  )}
                  <InboxList
                    messages={messages}
                    selectedId={selectedId}
                    updatedAt={query.dataUpdatedAt}
                    onRead={readMessage}
                  />
                  {query.hasNextPage && (
                    <Button
                      size="sm"
                      disabled={query.isFetching}
                      onClick={() => void query.fetchNextPage()}
                    >
                      {query.isFetchingNextPage
                        ? "Loading…"
                        : query.isFetchNextPageError
                          ? "Retry loading messages"
                          : "Load more"}
                    </Button>
                  )}
                </>
              )}
            </div>
            {showMessages && (
              <div className="inbox-list-footer">
                {messages.length}{" "}
                {messages.length === 1 ? "message" : "messages"}
                {query.hasNextPage ? " loaded" : ""}
              </div>
            )}
          </div>
        )}
        {showReader ? (
          <MessageReader
            key={JSON.stringify([selectedId, board])}
            account={account}
            id={selectedId}
            request={
              board
                ? {
                    messages,
                    source: readMessage,
                    decisionOnly: selectedRow?.work?.decisionOnly === true,
                    showPanel: panel === "progress",
                    onClosePanel: closePanel,
                    onShowPanel: () => openPanel("progress"),
                    onWorkload: () => openPanel("agents"),
                    onLegacyWork:
                      workers && !workers.requests ? setLegacyWork : undefined,
                  }
                : undefined
            }
            focused={focused}
            showDetails={showDetails}
            refreshing={query.isFetching}
            imagesSupported={destinations?.imagesSupported === true}
            onBack={() => {
              setSelectedId(null);
              setPanel("closed");
            }}
            onRefresh={refreshInbox}
          />
        ) : !compact && (showMessages || board) ? (
          <section className="inbox-reader-pane" aria-label="Reading pane">
            <EmptyState
              size="compact"
              illustration="updates"
              title={board ? "Select a conversation" : "Select a message"}
              description={
                destinations?.threadsSupported
                  ? "Read the full thread and reply here."
                  : undefined
              }
            />
          </section>
        ) : null}
        {boardWorkers && panel === "agents" && (
          <InboxAgentWorkload
            state={boardWorkers}
            messages={messages}
            selectedMessageId={selectedId ?? undefined}
            onSelect={readMessage}
            onClose={closePanel}
            onSelectedWork={() =>
              selectedId ? openPanel("progress") : closePanel()
            }
            refreshFailed={agents.isError}
            onRefresh={refreshInbox}
            actions={
              <>
                <LocalAgentSetup projects={projects} compact={false} />
                <WorkerSetup state={boardWorkers} compact={false} />
              </>
            }
          />
        )}
      </div>
      {composing && destinations && !accessLost && (
        <InboxComposer
          account={account}
          destinations={destinations}
          onClose={() => setComposing(false)}
          onSent={() => {
            setComposing(false);
            if (filter !== "open") setFilter("all");
            notify({ title: "Message sent" });
          }}
        />
      )}
    </div>
  );
  return (
    <LocalAgents
      account={account}
      enabled={!!workers && workers.orchestrationVersion === 1}
      generalWorkVersion={workers ? workers.generalWorkVersion : undefined}
    >
      {content}
    </LocalAgents>
  );
}
