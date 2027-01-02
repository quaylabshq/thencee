import {
  ChevronDownIcon,
  FolderIcon,
  LockIcon,
  PlusIcon,
  SearchIcon,
  SlidersHorizontalIcon,
} from "lucide-react";
import { useMemo, useState } from "react";
import { Button } from "../ui/button.js";
import { EmptyState } from "../ui/empty-state.js";
import { Icon } from "../ui/icon.js";
import { IconButton } from "../ui/icon-button.js";
import { ItemMenuButton } from "../ui/item-menu.js";
import { SegmentedControl } from "../ui/segmented-control.js";
import { TextField } from "../ui/text-field.js";
import { UpdatedTime } from "../ui/updated-time.js";
import { useLocalAgents } from "./inbox-local.js";
import {
  checkpointProgress,
  hasLocalApproval,
  requestStatus,
  workGroup,
} from "./inbox-request.js";
import { agentRows } from "./inbox-routing.js";
import type { InboxMessage } from "./use-inbox.js";
import type { Work, Workers } from "./inbox-work.js";

const groups = ["Needs you", "Working", "Open", "Done"] as const;
type Group = (typeof groups)[number];
type Filter = "All" | Group;
const filters: Filter[] = ["All", ...groups];
type Scope =
  | "All work"
  | "Assigned to me"
  | "Assigned to agents"
  | "Unassigned"
  | "Team"
  | "Only me";

export interface BoardRow {
  id: string;
  message?: InboxMessage;
  work?: Work;
}

export function boardRows(messages: InboxMessage[], requests: Work[] = []) {
  const messagesById = new Map(
    messages.map((message) => [message.id, message]),
  );
  const rows = new Map<string, BoardRow>(
    messages.map((message) => [message.id, { id: message.id, message }]),
  );
  for (const work of requests) {
    const previous = rows.get(work.messageId);
    if (
      previous?.work &&
      (previous.work.updatedAt > work.updatedAt ||
        (previous.work.updatedAt === work.updatedAt &&
          (previous.work.version > work.version ||
            (previous.work.version === work.version &&
              previous.work.decisionOnly))))
    )
      continue;
    rows.set(work.messageId, {
      ...previous,
      id: work.messageId,
      message: work.decisionOnly ? undefined : messagesById.get(work.messageId),
      work,
    });
  }
  return [...rows.values()];
}

export function boardStatus(
  message?: InboxMessage,
  work?: Work,
  approval = false,
) {
  if (work) return requestStatus(work, approval);
  return message?.status === "done"
    ? "Completed"
    : message?.status === "claimed"
      ? "Assigned"
      : "Unassigned";
}

function rowGroup(row: BoardRow, approval: boolean): Group {
  if (row.work) return workGroup(row.work, approval);
  if (row.message?.status === "done") return "Done";
  if (row.message?.assignedAgentName && row.message.status === "claimed")
    return "Working";
  return "Open";
}

export function boardTone(
  message?: InboxMessage,
  work?: Work,
  approval = false,
) {
  if (work?.status === "finished" || (!work && message?.status === "done"))
    return "done";
  if (
    work?.status === "attention" ||
    (work?.status === "blocked" && !work.brief?.prompt)
  )
    return "error";
  if (work && workGroup(work, approval) === "Needs you") return "attention";
  if (work && requestStatus(work, approval) === "In progress") return "active";
  return undefined;
}

function updated(row: BoardRow) {
  const messageTime =
    row.message?.lastActivityAt ?? row.message?.createdAt ?? "";
  return row.work && row.work.updatedAt > messageTime
    ? row.work.updatedAt
    : messageTime;
}

function title(row: BoardRow) {
  return row.work?.decisionOnly
    ? row.work.title || "Private decision"
    : (row.message?.title ?? row.work?.title ?? "Conversation");
}

function projectId(row: BoardRow) {
  return row.work?.decisionOnly
    ? null
    : (row.message?.projectId ?? row.work?.projectId);
}

export function BoardStatus({
  message,
  work,
  approval,
}: {
  message?: InboxMessage;
  work?: Work;
  approval?: boolean;
}) {
  return (
    <span
      className="inbox-board-status"
      data-tone={boardTone(message, work, approval)}
    >
      <span className="inbox-board-dot" aria-hidden="true" />
      {boardStatus(message, work, approval)}
    </span>
  );
}

function WorkRow({
  row,
  approval,
  projectName,
  selected,
  onRead,
  state,
}: {
  row: BoardRow;
  approval: boolean;
  projectName: string;
  selected: boolean;
  onRead: (id: string) => void;
  state: Workers;
}) {
  const { message, work } = row;
  const progress = work && !work.decisionOnly && checkpointProgress(work);
  const count =
    work && !work.decisionOnly
      ? work.routing
        ? agentRows(work, state.executors).length +
          Number(work.routing === "coordinated")
        : 1
      : message?.assignedAgentName
        ? 1
        : 0;
  return (
    <li>
      <Button
        variant="secondary"
        type="button"
        id={`inbox-message-${row.id}`}
        aria-current={selected || undefined}
        className="inbox-board-row"
        onClick={() => onRead(row.id)}
      >
        <span className="inbox-board-row-title">
          <strong title={title(row)}>{title(row)}</strong>
          {updated(row) && <UpdatedTime value={updated(row)} />}
        </span>
        <span className="inbox-board-row-meta">
          <span title={projectName}>
            <Icon icon={projectId(row) ? FolderIcon : LockIcon} size="sm" />
            {projectName}
          </span>
          <BoardStatus message={message} work={work} approval={approval} />
        </span>
        <span className="inbox-board-row-progress">
          {progress && progress.total > 0 && (
            <>
              <progress
                aria-label="Completed checkpoints"
                value={progress.completed}
                max={progress.total}
              />
              <span>
                {progress.completed}/{progress.total} steps
              </span>
              {count > 0 && <span aria-hidden="true">·</span>}
            </>
          )}
          {work?.decisionOnly
            ? "Shared privately"
            : count > 0
              ? `${count} ${count === 1 ? "agent" : "agents"}`
              : message?.claimedByName
                ? `Assigned to ${message.claimedByName}`
                : "No agent assigned"}
        </span>
      </Button>
    </li>
  );
}

export function InboxBoardList({
  rows,
  state,
  projects,
  selectedId,
  hidden,
  canCompose,
  onCompose,
  onRead,
  refreshFailed,
  onRefresh,
  hasMore,
  loadingMore,
  moreFailed,
  onMore,
}: {
  rows: BoardRow[];
  state: Workers;
  projects: { id: string; name: string }[];
  selectedId: string | null;
  hidden: boolean;
  canCompose: boolean;
  onCompose: () => void;
  onRead: (id: string) => void;
  refreshFailed: boolean;
  onRefresh: () => void;
  hasMore: boolean;
  loadingMore: boolean;
  moreFailed: boolean;
  onMore: () => void;
}) {
  const [filter, setFilter] = useState<Filter>("All");
  const [query, setQuery] = useState("");
  const [project, setProject] = useState("");
  const [scope, setScope] = useState<Scope>("All work");
  const local = useLocalAgents();
  const executors = local?.data?.executors;
  const sorted = useMemo(
    () =>
      rows
        .map((row) => {
          const approval = row.work
            ? hasLocalApproval(row.work, executors)
            : false;
          return { row, approval, group: rowGroup(row, approval) };
        })
        .sort((a, b) => updated(b.row).localeCompare(updated(a.row))),
    [rows, executors],
  );
  const needsYou = sorted.filter((entry) => entry.group === "Needs you").length;
  const working = sorted.filter((entry) => entry.group === "Working").length;
  const projectName = (row: BoardRow) =>
    row.work?.decisionOnly
      ? "Private"
      : (row.message?.projectName ??
        projects.find((item) => item.id === projectId(row))?.name ??
        (projectId(row) ? "Project" : "Only me"));
  const projectMenu = [{ id: "", name: "All projects" }, ...projects];
  const activeProject = projectMenu.find((item) => item.id === project);
  const scopeOptions: Scope[] = [
    "All work",
    "Assigned to me",
    "Assigned to agents",
    "Unassigned",
    "Team",
    "Only me",
  ];
  const visible = sorted.filter(({ row, group }) => {
    if (filter !== "All" && filter !== group) return false;
    if (activeProject?.id && activeProject.id !== projectId(row)) return false;
    const assigned =
      (!!row.work && !row.work.decisionOnly) ||
      !!row.message?.assignedAgentName;
    switch (scope) {
      case "Assigned to me":
        if (!row.message?.claimedByYou || assigned) return false;
        break;
      case "Assigned to agents":
        if (!assigned) return false;
        break;
      case "Unassigned":
        if (assigned || row.message?.status !== "open") return false;
        break;
      case "Team":
        if (!projectId(row)) return false;
        break;
      case "Only me":
        if (projectId(row)) return false;
        break;
    }
    return [
      title(row),
      projectName(row),
      row.work?.decisionOnly ? "" : row.work?.workerName,
      row.message?.assignedAgentName,
    ]
      .filter(Boolean)
      .join(" ")
      .toLocaleLowerCase()
      .includes(query.trim().toLocaleLowerCase());
  });
  return (
    <aside className="inbox-board-list" aria-label="Inbox work" hidden={hidden}>
      <div className="inbox-board-list-head">
        <div className="inbox-board-list-title">
          <strong>Inbox</strong>
          <IconButton
            icon={PlusIcon}
            size="sm"
            variant="tertiary"
            aria-label="New message"
            title="New message"
            disabled={!canCompose}
            onClick={onCompose}
          />
        </div>
        <TextField
          size="sm"
          icon={SearchIcon}
          aria-label="Search work"
          placeholder="Search work…"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <SegmentedControl
          label="Work status"
          value={filter}
          options={filters.map((value) => ({
            value,
            label:
              value === "Needs you" && needsYou
                ? `Needs you ${needsYou}`
                : value,
          }))}
          onChange={setFilter}
        />
        <div className="inbox-board-scope">
          <ItemMenuButton
            label="Filter by project"
            actions={projectMenu.map((item) => ({
              id: item.id || "all",
              label: item.name,
              icon: FolderIcon,
              onSelect: () => setProject(item.id),
            }))}
          >
            <Icon icon={FolderIcon} size="sm" />
            <span>{activeProject?.name ?? "All projects"}</span>
            <Icon icon={ChevronDownIcon} size="sm" />
          </ItemMenuButton>
          <ItemMenuButton
            label="Filter work assignment or visibility"
            actions={scopeOptions.map((value) => ({
              id: value,
              label: value,
              icon: value === "Only me" ? LockIcon : SlidersHorizontalIcon,
              onSelect: () => setScope(value),
            }))}
          >
            <Icon icon={SlidersHorizontalIcon} size="sm" />
            <span>{scope}</span>
            <Icon icon={ChevronDownIcon} size="sm" />
          </ItemMenuButton>
        </div>
      </div>
      <div className="inbox-board-list-scroll">
        {refreshFailed && (
          <p role="alert" className="inbox-action-error">
            Couldn’t refresh work.{" "}
            <Button size="sm" onClick={onRefresh}>
              Try again
            </Button>
          </p>
        )}
        {!visible.length && (
          <EmptyState
            size="compact"
            title={rows.length ? "No matching work" : "No conversations yet"}
            description={
              rows.length
                ? "Try another search or filter."
                : "Send a message to coordinate work with your team."
            }
          />
        )}
        {groups.map((group) => {
          const entries = visible.filter((entry) => entry.group === group);
          return (
            entries.length > 0 && (
              <section className="inbox-board-group" key={group}>
                <h3>
                  {group} <small>{entries.length}</small>
                </h3>
                <ul aria-label={group}>
                  {entries.map(({ row, approval }) => (
                    <WorkRow
                      key={row.id}
                      row={row}
                      approval={approval}
                      projectName={projectName(row)}
                      selected={selectedId === row.id}
                      onRead={onRead}
                      state={state}
                    />
                  ))}
                </ul>
              </section>
            )
          );
        })}
        {hasMore && (
          <Button size="sm" disabled={loadingMore} onClick={onMore}>
            {loadingMore
              ? "Loading…"
              : moreFailed
                ? "Retry loading messages"
                : "Load more"}
          </Button>
        )}
      </div>
      <footer className="inbox-board-list-footer">
        <span>
          {visible.length}{" "}
          {visible.length === 1 ? "conversation" : "conversations"}
          {hasMore ? " loaded" : ""}
        </span>
        <span>{working} active or waiting</span>
      </footer>
    </aside>
  );
}
