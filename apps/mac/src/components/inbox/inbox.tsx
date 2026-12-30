import {
  Activity,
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
import { LocalAgents, LocalAgentSetup } from "./inbox-local.js";
import { InboxAgentMenu, InboxAssigneeMenu } from "./inbox-agent-menu.js";
import { InboxWork, WorkerSetup, useInboxWorkers } from "./inbox-work.js";
import { InboxRequest, RequestList } from "./inbox-request.js";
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

function MessageScope({ message }: { message: InboxMessage }) {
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
        icon={message.projectId ? InboxTeamIcon : InboxPrivateIcon}
        size="sm"
      />
      <span>{label}</span>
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
  workersEnabled,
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
  workersEnabled: boolean;
  request?: {
    fromQueue: boolean;
    decisionOnly: boolean;
    headerActions: HTMLDivElement | null;
    messages: InboxMessage[];
    source: (id: string) => void;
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
  const context = details.data?.decisionContext;
  const privateMessage = decisionOnly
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
    : work?.decisionOnly
      ? undefined
      : readable;
  const sourceThread = work
    ? work.brief?.inboxThread &&
      !work.brief.prompt &&
      !work.brief.ownerReview &&
      (!request?.fromQueue || work.status === "waiting")
    : readable?.status === "open" &&
      readable.assignableAgents?.some((item) => item.coordinator);
  const coordination =
    request &&
    !sourceThread &&
    details.data?.coordinationVersion === 1 &&
    (work ||
      (availableAgents(details.data, readable?.projectId).available &&
        (readable?.status === "open" ||
          (readable?.status === "claimed" && readable.claimedByYou))));
  const handoffScope = {
    ...account,
    projectId: readable?.projectId ?? undefined,
  };
  const agentThread = details.data?.coordinationVersion === 1 && !!request;
  const combinedPicker = agentThread && !!readable?.assignableAgents?.length;
  const canClaim = Boolean(
    !combinedPicker &&
    !coordination &&
    handoffScope.projectId &&
    readable?.status === "open",
  );
  const handoffVariant = useFeatureFlags(
    handoffScope,
    canClaim,
  ).inbox_handoff_cta;
  useFlagExposure(handoffScope, "inbox_handoff_cta", handoffVariant, canClaim);
  const showContext = showDetails && !agentThread;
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
        ? active?.closest(".inbox-list-pane, .inbox-toolbar")
        : active === threadRefresh.current)
    ) {
      back.current?.focus();
    }
  }, [focused]);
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
  if (request && (decisionOnly || readable) && details.isPending)
    return <InboxLoading title="Loading request" id="inbox-request" />;
  if (
    (decisionOnly && !privateMessage) ||
    (request && readable && details.data === null)
  ) {
    return (
      <section className="inbox-reader-pane" aria-label="Request unavailable">
        <div className="inbox-reader-actions">
          <Button onClick={onBack}>Back to Inbox</Button>
          <Button onClick={onRefresh}>Refresh Inbox</Button>
        </div>
        <EmptyState
          title="Request unavailable"
          description="Refresh to check your access to this message."
        />
      </section>
    );
  }
  const privateRequest =
    request && privateMessage && coordination && details.data ? (
      <InboxRequest
        {...request}
        account={account}
        message={privateMessage}
        state={details.data}
        refreshFailed={details.isError}
        refresh={onRefresh}
        back={onBack}
      />
    ) : null;
  if (privateRequest && !work?.brief?.inboxThread) return privateRequest;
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
            {readable && <MessageScope message={readable} />}
            <IconButton
              ref={threadRefresh}
              className="inbox-reader-refresh"
              icon={InboxRefreshIcon}
              size="sm"
              variant="tertiary"
              aria-label="Refresh Inbox"
              title="Refresh Inbox"
              hidden={!focused}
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
                <span
                  ref={status}
                  className="inbox-row-status"
                  data-status={readable.status}
                  role="status"
                  tabIndex={-1}
                >
                  {statusLabel[readable.status]}
                </span>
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
                {readable.status === "open" && assignableAgents.length > 0 && (
                  <InboxAgentMenu
                    agents={assignableAgents}
                    onClaim={
                      combinedPicker
                        ? () => change({ action: "claim" })
                        : undefined
                    }
                    disabled={mutation.isPending}
                    onAssign={(agentConnectionId) =>
                      change({ action: "assign", agentConnectionId })
                    }
                  />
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
            {request && details.isError && (
              <p role="alert">
                Couldn’t load private work.{" "}
                <Button size="sm" onClick={onRefresh}>
                  Try again
                </Button>
              </p>
            )}
            {workersEnabled && (
              <InboxWork account={account} message={message} />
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
          project={!!message.projectId}
          imagesSupported={imagesSupported}
          disabled={!replies.data}
        />
      )}
    </section>
  );
  return (
    <>
      {privateRequest}
      <Activity mode={privateRequest ? "hidden" : "visible"}>{thread}</Activity>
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
  const [requests, setRequests] = useState(false);
  const [group, setGroup] = useState<
    "Needs you" | "Working" | "Finished" | "All"
  >("All");
  const [threadId, setThreadId] = useState<string | null>(null);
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
  const readMessage = useCallback((id: string) => {
    returnTo.current = id;
    setSelectedId(id);
  }, []);
  const { notify } = useToasts();
  const pending = query.isFetching && !query.isFetchedAfterMount;
  const unavailable = inboxFailure(query.error, "unsupported");
  const accessLost = inboxAccessLost(query.error);
  const canRead = !accessLost && !unavailable && !!destinations;
  const agents = useInboxWorkers(account, canRead);
  const workers = canRead && !inboxAccessLost(agents.error) && agents.data;
  const showMessages =
    messages.length > 0 && !pending && !unavailable && !accessLost;
  const coordinated = !!workers && workers.coordinationVersion === 1;
  const compactAgents =
    coordinated &&
    workers.orchestrationVersion === 1 &&
    width > 0 &&
    width < 690;
  const queue = coordinated && requests;
  const compact =
    (width > 0 && width < READING_PANE_MIN_WIDTH) ||
    !!(coordinated && selectedId) ||
    queue;
  const showReader = selectedId !== null && !accessLost;
  const focused = compact && showReader;
  const showDetails = focused && width >= THREAD_DETAILS_MIN_WIDTH;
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
    >
      {headerActions &&
        !(coordinated && selectedId && !threadId) &&
        createPortal(
          <div className="inbox-reader-actions">
            {threadId && coordinated ? (
              <Button size="sm" onClick={() => setThreadId(null)}>
                Back to request
              </Button>
            ) : (
              coordinated && (
                <Button
                  size="sm"
                  onClick={() => {
                    setRequests(!queue);
                    setSelectedId(null);
                    setThreadId(null);
                  }}
                >
                  {queue
                    ? "Messages"
                    : "Requests" +
                      (workers.needsYou ? " · " + workers.needsYou : "")}
                </Button>
              )
            )}
            <LocalAgentSetup projects={projects} compact={compactAgents} />
            {workers && <WorkerSetup state={workers} compact={compactAgents} />}
            <Button
              variant="primary"
              size="sm"
              aria-label="New message"
              title={compactAgents ? "New message" : undefined}
              disabled={
                pending ||
                query.isError ||
                !destinations ||
                !(destinations.privateAvailable || destinations.projects.length)
              }
              onClick={(event) => {
                event.currentTarget.focus({ preventScroll: true });
                setComposing(true);
              }}
            >
              <Icon icon={InboxComposeIcon} />
              {!compactAgents && " New message"}
            </Button>
          </div>,
          headerActions,
        )}
      <div ref={workspace} className="inbox-workspace">
        {queue ? (
          !focused && (
            <RequestList
              state={workers}
              onRead={readMessage}
              refresh={refreshInbox}
              failed={agents.isError}
              filter={group}
              setFilter={setGroup}
            />
          )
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
            key={JSON.stringify([selectedId, threadId, coordinated])}
            account={account}
            id={threadId ?? selectedId}
            request={
              coordinated && !threadId
                ? {
                    messages,
                    headerActions,
                    source: setThreadId,
                    fromQueue: queue,
                    decisionOnly:
                      queue &&
                      !!workers &&
                      !!workers.requests?.some(
                        (row) =>
                          row.messageId === selectedId && row.decisionOnly,
                      ),
                  }
                : undefined
            }
            workersEnabled={!!workers && !coordinated}
            focused={focused}
            showDetails={showDetails}
            refreshing={query.isFetching}
            imagesSupported={destinations?.imagesSupported === true}
            onBack={() => {
              setThreadId(null);
              setSelectedId(null);
            }}
            onRefresh={refreshInbox}
          />
        ) : !compact && showMessages ? (
          <section className="inbox-reader-pane" aria-label="Reading pane">
            <EmptyState
              size="compact"
              illustration="updates"
              title="Select a message"
              description={
                destinations?.threadsSupported
                  ? "Read the full thread and reply here."
                  : undefined
              }
            />
          </section>
        ) : null}
      </div>
      {composing && destinations && !accessLost && (
        <InboxComposer
          account={account}
          destinations={destinations}
          onClose={() => setComposing(false)}
          onSent={() => {
            setComposing(false);
            setRequests(false);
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
      enabled={!!workers && coordinated && workers.orchestrationVersion === 1}
    >
      {content}
    </LocalAgents>
  );
}
