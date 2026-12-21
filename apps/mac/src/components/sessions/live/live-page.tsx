import React, { useEffect, useId, useRef, useState } from "react";
import {
  UsersIcon,
  LaptopIcon,
  FolderIcon,
  LockIcon,
  CheckIcon,
} from "lucide-react";
import type { Project, ProjectMember } from "../../../types.js";
import { Button } from "../../ui/button.js";
import { SegmentedControl } from "../../ui/segmented-control.js";
import { isConsumer } from "../../access/knowledge-roles.js";
import { Modal } from "../../ui/modal.js";
import { PermissionSelect } from "../../access/permission-select.js";
import { TextField } from "../../ui/text-field.js";
import { sourceName } from "../../projects/source-label.js";
import { CanvasList, type CanvasRow } from "./canvas-list.js";
import {
  agentName,
  CanvasSetup,
  firstAgent,
  providers,
  useAgents,
  type Agents,
} from "./canvas-setup.js";
import { Conversation } from "./conversation.js";
import {
  live,
  useFeed,
  useSubscription,
  useLiveEvents,
  type Scope,
  type Account,
  type Alert,
  type Selection,
  type Directory,
  type Provider,
  type Room,
  type Local,
} from "./session.js";
import "./live.css";
import "./live-dialog.css";

export function LiveIndicator({ scope }: { scope: Scope }) {
  useSubscription(scope, false);
  const rooms = useFeed(
    () => live<{ rooms: Room[] }>(scope, "list"),
    "team",
    scope.projectId,
    scope.projectId,
  );
  const attention = useFeed(
    () => live<{ sharing: number; approval: number }>(scope, "attention"),
    "local",
    scope.accountId,
  );
  const liveCount =
    rooms.value?.rooms?.filter((r) => !["ended", "offline"].includes(r.state))
      .length ?? 0;
  const { sharing, approval } = attention.value ?? {};
  if (!liveCount && !sharing && !approval) return null;
  return (
    <small
      className="project-section-badge"
      data-status={approval ? "pending" : "open"}
      title={`${liveCount} live · ${sharing ?? 0} sharing · ${approval ?? 0} awaiting approval`}
    >
      {approval
        ? `${approval} waiting`
        : sharing
          ? `${sharing} sharing`
          : liveCount}
    </small>
  );
}

export function LiveAlerts({ account }: { account: Account }) {
  const [error, setError] = useState("");
  useLiveEvents();
  const alerts = useFeed(
    () => live<Alert[]>(account, "alerts"),
    "alerts",
    account.accountId,
  );
  const [now, tick] = useState(Date.now);
  const [dismissed, dismiss] = useState<string[]>([]);
  const alertKey = (a: Alert) => JSON.stringify([a.roomId, a.id, a.revision]);
  const pending = Array.isArray(alerts.value)
    ? alerts.value
        .filter((a) => a.expires > now && !dismissed.includes(alertKey(a)))
        .map((a) => ({
          ...a,
          seconds: Math.min(8, Math.ceil((a.expires - now) / 1000)),
        }))
    : [];
  const showing = pending.length > 0;
  useEffect(() => {
    if (!showing) return;
    tick(Date.now());
    const timer = window.setInterval(() => tick(Date.now()), 200);
    return () => window.clearInterval(timer);
  }, [showing]);
  async function veto(a: Alert) {
    try {
      await live({ ...account, projectId: a.projectId }, "cancel", {
        roomId: a.roomId,
        id: a.id,
        revision: a.revision,
      });
      setError("");
      alerts.refresh();
    } catch (e) {
      setError(String(e));
    }
  }
  if (!pending?.length) return null;
  return (
    <aside className="live-alerts" aria-label="Pending directions">
      {pending.map((a) => (
        <section key={alertKey(a)}>
          <strong role="alert">
            {a.authorName} wants to steer {a.title}
          </strong>
          <p>
            {a.text}
            {!!a.imageCount && ` · ${a.imageCount} attached image(s)`}
          </p>
          <div className="live-toolbar">
            <Button variant="primary" onClick={() => void veto(a)}>
              Cancel steer · {a.seconds}s
            </Button>
            <Button
              variant="tertiary"
              onClick={() =>
                dismiss((previous) => [...previous.slice(-63), alertKey(a)])
              }
            >
              Dismiss
            </Button>
          </div>
        </section>
      ))}
      {error && <p role="alert">{error}</p>}
    </aside>
  );
}

type Audience = "team" | "private";
const audiences = [
  {
    value: "private",
    title: "Only me",
    line: "Only you can see this canvas.",
    Mark: LockIcon,
  },
  {
    value: "team",
    title: "Share with team",
    line: "Your project team can follow it. Writers can prompt.",
    Mark: UsersIcon,
  },
] as const;

function Access({
  value,
  onChange,
  locked,
  disabled,
}: {
  value: Audience;
  onChange: (value: Audience) => void;
  /** Why this person can't share: sharing stays visible but can't be chosen. */
  locked?: string;
  disabled: boolean;
}) {
  const id = useId();
  const group = useRef<HTMLDivElement>(null);
  const off = (option: Audience) =>
    disabled || (Boolean(locked) && option === "team");
  const open = audiences.map((a) => a.value).filter((a) => !off(a));
  return (
    <div className="canvas-new-field" data-field="access">
      <span className="canvas-new-label">Access</span>
      <div
        ref={group}
        className="canvas-new-access"
        role="radiogroup"
        aria-label="Who can see this canvas"
        onKeyDown={(event) => {
          const step =
            event.key === "ArrowDown" || event.key === "ArrowRight"
              ? 1
              : event.key === "ArrowUp" || event.key === "ArrowLeft"
                ? -1
                : 0;
          if (!step) return;
          event.preventDefault();
          const focused = (event.target as HTMLElement).closest<HTMLElement>(
            "[data-audience]",
          )?.dataset.audience as Audience | undefined;
          const at = open.indexOf(focused ?? value);
          const next = open[(at + step + open.length) % open.length];
          if (!next) return;
          if (next !== value) onChange(next);
          group.current
            ?.querySelector<HTMLElement>(`[data-audience="${next}"]`)
            ?.focus();
        }}
      >
        {audiences.map(({ value: option, title, line, Mark }) => (
          <button
            key={option}
            type="button"
            role="radio"
            className="canvas-new-option"
            data-audience={option}
            aria-checked={value === option}
            aria-labelledby={`${id}-${option}`}
            aria-describedby={`${id}-${option}-line${
              locked && option === "team" ? ` ${id}-locked` : ""
            }`}
            tabIndex={value === option ? 0 : -1}
            disabled={off(option)}
            onClick={() => onChange(option)}
          >
            <span className="canvas-new-option-mark" aria-hidden="true">
              <Mark size={16} />
            </span>
            <span className="canvas-new-option-text">
              <span id={`${id}-${option}`} className="canvas-new-option-title">
                {title}
              </span>
              <span id={`${id}-${option}-line`}>{line}</span>
            </span>
            {value === option && (
              <CheckIcon className="canvas-new-option-check" size={16} aria-hidden />
            )}
          </button>
        ))}
      </div>
      {locked && (
        <p id={`${id}-locked`} className="canvas-new-note">
          {locked}
        </p>
      )}
    </div>
  );
}

// A project linked by its path alone has no folder id, so start sends none.
const projectFolder = "project-folder";

function NewCanvas({
  sharing,
  sharingLocked,
  project,
  agents,
  onClose,
  onStart,
  busy,
  error,
}: {
  project: Project;
  agents?: Agents;
  onClose: () => void;
  sharing: boolean;
  /** Why this person can't share, when the team exists but they can't publish. */
  sharingLocked?: string;
  onStart: (input: Record<string, string | boolean>) => void;
  busy: boolean;
  error: string;
}) {
  const folders =
    project.sources?.filter(
      (s) => s.path && !s.removedAt && !s.mergedIntoSourceId,
    ) ?? [];
  const [source, setSource] = useState<Provider>(() => firstAgent(agents));
  const [audience, setAudience] = useState<Audience>("team");
  const [picked, pickFolder] = useState<string>();
  const folder = picked ?? folders[0]?.id;
  // Mode is set in the message box; a new canvas starts with full access.
  const [mode, changeMode] = useState(fullAccess(source));
  const [title, setTitle] = useState("");
  const folderMark = <FolderIcon size={14} aria-hidden="true" />;
  return (
    <Modal
      className="live-dialog canvas-new"
      title="New Canvas"
      onClose={() => {
        if (!busy) onClose();
      }}
      closeDisabled={busy}
      error={startError(error, source)}
      footer={
        <Button
          type="submit"
          form="live-start"
          variant="primary"
          disabled={busy || !title.trim()}
        >
          {busy ? "Creating…" : "Create Canvas"}
        </Button>
      }
    >
      <form
        className="live-form canvas-new-form"
        id="live-start"
        onSubmit={(event) => {
          event.preventDefault();
          if (busy || !title.trim()) return;
          onStart({
            title: title.trim(),
            source,
            integrations: true,
            shareLive: sharing && audience === "team",
            ...(mode ? { mode, confirmed: true } : {}),
            ...(folder ? { sourceId: folder } : {}),
          });
        }}
      >
        <SegmentedControl
          label="Local agent"
          className="canvas-new-agents"
          value={source}
          disabled={busy}
          onChange={(value) => {
            setSource(value);
            changeMode(fullAccess(value));
          }}
          options={providers.map((value) => ({
            value,
            disabled: Boolean(agents) && !agents?.failed && !agents?.[value],
            label: (
              <>
                <img
                  alt=""
                  src={`${import.meta.env.BASE_URL}source-icons/${value}.svg`}
                />
                {agentName(value)}
              </>
            ),
          }))}
        />
        <TextField
          label="Canvas name"
          maxLength={120}
          value={title}
          disabled={busy}
          placeholder="What are you working on?"
          onChange={(e) => setTitle(e.target.value)}
        />
        <div className="canvas-new-field" data-field="folder">
          <span className="canvas-new-label">Folder</span>
          <PermissionSelect
            label="Working folder"
            value={folder ?? projectFolder}
            onChange={(value) => {
              if (value !== projectFolder) pickFolder(value);
            }}
            disabled={busy}
            options={
              folders.length
                ? folders.map((f) => ({
                    value: f.id,
                    label: f.name,
                    mark: folderMark,
                  }))
                : [
                    {
                      value: projectFolder,
                      label: project.name,
                      mark: folderMark,
                    },
                  ]
            }
          />
        </div>
        {(sharing || sharingLocked) && (
          <Access
            value={sharing ? audience : "private"}
            onChange={setAudience}
            locked={sharing ? undefined : sharingLocked}
            disabled={busy}
          />
        )}
      </form>
    </Modal>
  );
}

// Setup is marked done per project, so a new project starts with setup again.
const startedKey = (projectId: string) => `canvas-started:${projectId}`;
function stored(key: string) {
  try {
    return Boolean(localStorage.getItem(key));
  } catch {
    return false;
  }
}

function fullAccess(source: Provider): string {
  return source === "claude" ? "Bypass permissions" : "Full access";
}
// The agents report sign-in and install problems in their own words.
function startError(error: string, source: Provider) {
  if (/sign in to the local agent/i.test(error))
    return `${sourceName(source)} needs sign-in.`;
  if (/^(Error: )?Install /i.test(error))
    return `${sourceName(source)} is not installed.`;
  return error;
}

// The list shows one line at a time: a problem first, then loading, then empty.
function ListStatus({
  lines,
}: {
  lines: (false | "" | undefined | { alert?: boolean; text: string })[];
}) {
  const line = lines.find(Boolean);
  if (!line) return null;
  return <p role={line.alert ? "alert" : "status"}>{line.text}</p>;
}

export function LivePage({
  startRequest,
  consumed,
  scope,
  project,
  members,
  onConnectFolder,
  listOpen,
  onListShown,
}: {
  onConnectFolder: () => void;
  /** The person's choice from the top bar. Unset shows the list when it has rows. */
  listOpen?: boolean;
  onListShown?: (shown: boolean) => void;
  members: ProjectMember[];
  startRequest?: string;
  consumed: () => void;
  scope: Scope;
  project: Project;
}) {
  const [selection, setSelection] = useState<{
    target: Selection;
    initial?: Local;
  }>();
  const selected = selection?.target;
  const [, setStarted] = useState(0);
  const started = stored(startedKey(scope.projectId));
  function select(target?: Selection, initial?: Local) {
    setSelection(target ? { target, initial } : undefined);
    if (target && !started) {
      setStarted((count) => count + 1);
      try {
        localStorage.setItem(startedKey(scope.projectId), "1");
      } catch {
        // The first-visit screen shows again next time.
      }
    }
  }
  const connected = Boolean(
    project.path || project.sources?.some((s) => s.path && !s.removedAt),
  );
  // Setup shows until the first canvas opens, and again whenever the project
  // has no folder on this Mac, since nothing can start without one.
  const firstVisit = (!started || !connected) && !selected;
  const [closed, setClosed] = useState<string[]>();
  const agents = useAgents(scope);
  const [creating, create] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (startRequest === scope.projectId) {
      if (connected) create(true);
      else setError("Connect a project folder before creating a canvas.");
      consumed();
    }
  }, [scope.projectId, startRequest, consumed, connected]);
  const connection = useSubscription(scope);
  const local = useFeed(
    (last?: Directory) =>
      live<Directory>(scope, "discover", { refresh: !last }),
    "catalog",
    connected ? scope.projectId : undefined,
    scope.projectId,
  );
  const shared = useFeed(
    () => live<{ rooms: Room[]; eligible?: string[] }>(scope, "list"),
    "team",
    scope.projectId,
    scope.projectId,
  );
  // A consumer can read team canvases but can't publish one.
  const canShare = Boolean(shared.value) && !connection && !isConsumer(project);
  function refresh() {
    local.refresh();
    shared.refresh();
  }
  async function open(
    action: "start" | "open",
    input: Record<string, string | boolean>,
  ) {
    setBusy(true);
    setError("");
    try {
      const result = await live<Local>(scope, action, input);
      select({ localId: result.localId }, result);
      create(false);
      refresh();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  const headings = { Team: UsersIcon, "On this Mac": LaptopIcon };
  type Group = keyof typeof headings;
  const groups = new Map<Group, CanvasRow[]>();
  function item(
    group: Group,
    key: string,
    title: string,
    source: Provider,
    active: boolean,
    onClick: () => void,
    owner?: string,
    fork?: boolean,
  ) {
    const sharedBy =
      group === "Team" ? "Shared by " + (owner || "you") : "";
    const detail = [title, sourceName(source), sharedBy, fork && "Fork"]
      .filter(Boolean)
      .join(" · ");
    const rows = groups.get(group) ?? [];
    rows.push({
      key,
      title,
      source,
      detail,
      active,
      sharedBy: sharedBy || undefined,
      owner,
      fork,
      onOpen: () => {
        setError("");
        onClick();
      },
    });
    groups.set(group, rows);
  }
  const opened = local.value?.open.filter((e) => e.running !== false) ?? [];
  const rooms = new Map(
    (shared.value?.rooms ?? []).map((room) => [room.roomId, room]),
  );
  for (const entry of opened) {
    const room = entry.roomId ? rooms.get(entry.roomId) : undefined;
    const sharedHere =
      entry.roomId && room?.state !== "ended" && room?.state !== "offline";
    if (entry.roomId) rooms.delete(entry.roomId);
    item(
      sharedHere ? "Team" : "On this Mac",
      entry.localId,
      entry.title,
      entry.source,
      selected?.localId === entry.localId ||
        (!!entry.roomId && selected?.roomId === entry.roomId),
      () => select({ localId: entry.localId }),
      undefined,
      entry.continued,
    );
  }
  for (const room of rooms.values()) {
    if (["ended", "offline"].includes(room.state)) continue;
    item(
      "Team",
      room.roomId,
      room.title,
      room.source,
      selected?.roomId === room.roomId,
      () => select({ roomId: room.roomId }),
      room.ownerId === scope.accountId
        ? undefined
        : room.ownerName || "Teammate",
    );
  }
  for (const e of [...(local.value?.sessions ?? [])].sort(
    (a, b) =>
      Number(b.observed) - Number(a.observed) ||
      (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""),
  )) {
    if (!e.observed) continue;
    item(
      "On this Mac",
      e.resourceId,
      e.title,
      e.source,
      false,
      () => void open("open", { resourceId: e.resourceId }),
    );
  }
  const newSession = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.currentTarget.focus({ preventScroll: true });
    create(true);
    setError("");
  };
  const folderName =
    project.sources?.find(
      (s) => s.path && !s.removedAt && !s.mergedIntoSourceId,
    )?.name ?? (connected ? project.name : undefined);
  // A first visit shows the list only when it has something to open.
  const directory =
    listOpen ?? (!firstVisit || groups.size > 0);
  useEffect(() => onListShown?.(directory), [directory, onListShown]);
  const collapsed = closed ?? (firstVisit ? ["On this Mac"] : []);
  return (
    <section
      className="live-page"
      aria-label="Canvases"
      data-selected={Boolean(selected)}
      data-directory={directory}
    >
      <CanvasList
        hidden={!directory}
        groups={(Object.keys(headings) as Group[])
          .filter((group) => groups.has(group))
          .map((group) => ({
            name: group,
            icon: headings[group],
            rows: groups.get(group) ?? [],
          }))}
        collapsed={collapsed}
        onToggleGroup={(group) =>
          setClosed(
            collapsed.includes(group)
              ? collapsed.filter((name) => name !== group)
              : [...collapsed, group],
          )
        }
        onCreate={newSession}
        canCreate={connected}
        busy={busy}
      >
          <ListStatus
            lines={[
              local.error && { alert: true, text: local.error },
              error && !creating && { alert: true, text: error },
              shared.error && {
                text: "Team sharing is unavailable. You can still work locally.",
              },
              connection && { text: connection },
              ((connected &&
                (!local.value ||
                  (!groups.size && local.value.refreshPending)) &&
                !local.error) ||
                (!shared.value && !shared.error)) && { text: "Loading…" },
              !groups.size && { text: "No canvases yet." },
            ]}
          />
      </CanvasList>
      {selected ? (
        <Conversation
          key={selected.localId ?? selected.roomId}
          scope={scope}
          selected={selected}
          initial={selection?.initial}
          members={members
            .filter(
              (m) =>
                m.id !== scope.accountId &&
                shared.value?.eligible?.includes(m.id),
            )
            .map((m) => ({
              userId: m.id,
              name: m.displayName || m.name || "Team member",
            }))}
          automatic={Boolean(project.sharing?.session)}
          sharing={Boolean(shared.value) && !connection}
          canShare={canShare}
          refresh={refresh}
          back={() => {
            select(undefined);
            refresh();
          }}
        />
      ) : firstVisit ? (
        <CanvasSetup
          folder={folderName}
          agents={agents}
          busy={busy}
          onConnectFolder={onConnectFolder}
          onCreate={newSession}
        >
          {!directory && local.error && <p role="alert">{local.error}</p>}
          {!directory && error && !creating && <p role="alert">{error}</p>}
        </CanvasSetup>
      ) : (
        // Setup covers a project with no folder, so this only starts a canvas.
        <div className="live-empty">
          <Button variant="primary" onClick={newSession}>
            New Canvas
          </Button>
        </div>
      )}
      {creating && (
        <NewCanvas
          sharing={canShare}
          sharingLocked={
            Boolean(shared.value) && !connection && isConsumer(project)
              ? "You can view team canvases but can’t share in this project."
              : undefined
          }
          project={project}
          agents={agents}
          error={error}
          busy={busy}
          onStart={(input) => void open("start", input)}
          onClose={() => create(false)}
        />
      )}
    </section>
  );
}
