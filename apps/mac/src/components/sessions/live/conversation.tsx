import { PlanQuestions } from "./plan-questions.js";
import {
  CanvasSettings,
  type CanvasChanges,
  type Person,
} from "./canvas-settings.js";
import {
  CanvasPanel,
  NotesTab,
  mentions,
  useCanvasNotes,
  useNoteDraft,
  type CanvasNote,
} from "./canvas-notes.js";
import { createPortal } from "react-dom";
import { SessionSources, useFileReferences } from "./session-sources.js";
import {
  Bubble,
  groupByPosition,
  TranscriptHistory,
} from "./live-transcript.js";
import { sourceAccessMessage } from "../../../lib/source-access.js";
import { createRequestId } from "../../../lib/request-id.js";
import React, {
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useId,
} from "react";
import {
  ArrowRightIcon,
  ChevronRightIcon,
  FileTextIcon,
  SettingsIcon,
  TerminalIcon,
} from "lucide-react";
import { Button } from "../../ui/button.js";
import { Icon } from "../../ui/icon.js";
import { Modal } from "../../ui/modal.js";
import {
  Composer,
  QueueLine,
  ToolRows,
  type Options,
} from "./live-controls.js";
import { sourceName } from "../../projects/source-label.js";
import { folderDisplayName } from "../../projects/use-project-discovery.js";
import {
  live,
  CanvasError,
  readConversation,
  useFeed,
  usesOriginalControls,
  type Message,
  type Command,
  type Scope,
  type Snapshot,
  type Local,
  type Selection,
} from "./session.js";

const noMessages: Message[] = [];
const readPositions = new Map<string, number>();
type Panel = "files" | "end" | "close" | "approve";
type Run = (
  action: string,
  extra?: Record<string, unknown>,
) => Promise<boolean>;
type Member = { userId: string; name: string };

function usePromptQueue(commands: Command[], key: string | undefined) {
  const [local, setLocal] = useState<{ key: string; ids: string[] }>();
  const ids = useMemo<string[]>(() => {
    if (!key) return [];
    if (local?.key === key) return local.ids;
    try {
      const saved = JSON.parse(localStorage.getItem(key) ?? "[]");
      return Array.isArray(saved) ? saved : [];
    } catch {
      return [];
    }
  }, [key, local]);

  function dismiss(id: string) {
    if (!key) return false;
    const next = commands
      .filter(
        (c) => c.status === "expired" && (c.id === id || ids.includes(c.id)),
      )
      .map((c) => c.id);
    setLocal({ key, ids: next });
    try {
      localStorage.setItem(key, JSON.stringify(next));
      return true;
    } catch {
      return false;
    }
  }
  const queue = commands.filter(
    (c) =>
      !["sent", "canceled"].includes(c.status) &&
      !(c.status === "expired" && ids.includes(c.id)),
  );
  return { queue, dismiss };
}

export function Conversation({
  members,
  scope,
  selected,
  initial,
  connection,
  canShare,
  refresh,
  back,
}: {
  members: Member[];
  scope: Scope;
  selected: Selection;
  initial?: Local;
  connection: string;
  canShare: boolean;
  refresh: () => void;
  back: () => void;
}) {
  const local = useFeed(
    async (previous?: Local) => {
      const known =
        previous?.catalog && previous.localId === selected.localId
          ? previous.catalogRevision
          : undefined;
      const next = await live<Local>(scope, "local", {
        ...selected,
        catalogRevision: known,
      });
      if (known && next.catalogRevision === known && !next.catalog)
        next.catalog = previous?.catalog;
      return next;
    },
    "local",
    selected.localId,
    scope.projectId,
    { initial },
  );
  const host = local.value;
  const roomId = host?.roomId ?? selected.roomId;
  const team = useFeed(
    (previous?: Snapshot) => readConversation(scope, roomId!, previous),
    "team",
    roomId,
    scope.projectId,
    { offline: Boolean(connection) },
  );
  const room = team.value?.room;
  const current = host ?? room;
  const [writerRoom, setWriterRoom] = useState<string>();
  useLayoutEffect(() => {
    if (room?.state !== "offline" && room?.state !== "ended")
      setWriterRoom(room?.canPrompt ? room.roomId : undefined);
  }, [room?.roomId, room?.canPrompt, room?.state]);
  const recovering = Boolean(
    roomId &&
    (connection ||
      team.reconnecting ||
      room?.state === "offline" ||
      host?.reconnecting),
  );
  const archived = room?.state === "ended";
  const [panel, show] = useState<Panel>();
  const [preview, freeze] = useState<Local>();
  const [error, setError] = useState("");
  const approval =
    host?.control !== "watch" && host?.state === "approval"
      ? host.approval
      : undefined;
  const currentRequest =
    approval && preview?.approval?.id === approval.id ? approval : undefined;
  useEffect(() => {
    if (panel === "approve" && !currentRequest) {
      show(undefined);
      freeze(undefined);
      setError("");
    }
  }, [panel, currentRequest]);
  const [changing, setAction] = useState<string>();
  const moving = changing === "move";
  const [reading, readFiles] = useState(false);
  const busy = !!changing || reading;
  const [updating, changed] = useState<string>();
  const accessVersion = JSON.stringify([
    room?.collaborate,
    [...(room?.blocked ?? [])].sort(),
  ]);
  useEffect(() => {
    if (updating === accessVersion) changed(undefined);
  }, [updating, accessVersion]);
  const field = useRef<HTMLTextAreaElement>(null);
  const canvasFrame = useRef<HTMLDivElement>(null);
  const messageFooter = useRef<HTMLDivElement>(null);
  const moveButton = useRef<HTMLButtonElement>(null);
  const focusMove = useRef(false);
  const [settings, showSettings] = useState(false);
  const [side, setSide] = useState<"notes" | "sources">();
  const [slots, setSlots] = useState<{ title: Element; actions: Element }>();
  useLayoutEffect(() => {
    const title = document.getElementById("canvas-heading-slot");
    const actions = document.getElementById("canvas-actions-slot");
    setSlots(title && actions ? { title, actions } : undefined);
  }, []);
  const notesKey = roomId
    ? `canvas-notes:${scope.serviceOrigin}:${scope.accountId}:${scope.projectId}:${roomId}`
    : undefined;
  const { notes: sent, save: markSent } = useCanvasNotes(notesKey);
  const people = useMemo(() => {
    const all = new Map<string, { userId: string; name: string }>();
    for (const p of team.value?.participants ?? []) all.set(p.userId, p);
    for (const p of members) if (!all.has(p.userId)) all.set(p.userId, p);
    return [...all.values()];
  }, [team.value?.participants, members]);
  const me = useMemo(
    () => ({
      userId: scope.accountId,
      name:
        team.value?.participants?.find((p) => p.userId === scope.accountId)
          ?.name ??
        (room?.ownerId === scope.accountId ? room?.ownerName : undefined) ??
        "You",
    }),
    [team.value?.participants, scope.accountId, room?.ownerId, room?.ownerName],
  );
  const notes = useMemo<CanvasNote[]>(
    () =>
      (team.value?.notes ?? []).map((n) => ({
        id: n.id,
        authorId: n.authorId ?? "",
        authorName: n.authorName,
        text: n.text,
        sentBy: sent.find((m) => m.id === n.id)?.sentBy,
      })),
    [team.value?.notes, sent],
  );
  const [seen, setSeen] = useState(() =>
    notesKey ? Number(localStorage.getItem(notesKey + ":seen") ?? 0) : 0,
  );
  useEffect(() => {
    if (side !== "notes" || !notesKey) return;
    localStorage.setItem(notesKey + ":seen", String(notes.length));
    setSeen(notes.length);
  }, [side, notesKey, notes.length]);
  const unseenMention = notes
    .slice(seen)
    .some((n) => n.authorName !== me.name && mentions(n, me.name));
  const [images, setImages] = useState<string[]>([]);
  const savedImages = useRef<string[]>([]);
  const saved = useRef("");
  const [text, write] = useState("");
  const [editing, edit] = useState<Command & { roomId?: string }>();
  const [intent, setIntent] = useState<{
    id: string;
    text: string;
    images: string[];
  }>();
  const notePrompts = useRef(new Map<string, string>());
  const chat = useRef<HTMLElement>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const viewportHeight = useRef(0);
  const lastScrollTop = useRef(0);
  function followLatest(scroll: HTMLElement) {
    if (!follow.current) return;
    scroll.scrollTop = scroll.scrollHeight;
    lastScrollTop.current = scroll.scrollTop;
  }
  const [behind, markBehind] = useState(false);
  const [limit, page] = useState(80);
  const [citation, selectCitation] = useState<number>();
  const seenKey = JSON.stringify([
    scope.serviceOrigin,
    scope.accountId,
    scope.projectId,
    roomId,
  ]);
  const [lastRead, keep] = useState<{
    key: string;
    cursor: number;
    initial: number;
  }>();
  const cursor = team.value?.cursor;
  const noteDraft = useNoteDraft(notesKey, notes, cursor, async (note) => {
    try {
      await live(scope, "note", { roomId, ...note });
      team.refresh();
    } catch (error) {
      if (error instanceof CanvasError && error.kind === "connection") {
        team.recheck();
        throw new Error("Check the conversation before retrying.", {
          cause: error,
        });
      }
      throw error;
    }
  });
  useEffect(() => {
    if (cursor === undefined || !roomId || behind) return;
    const previous = readPositions.get(seenKey);
    keep((old) =>
      old?.key === seenKey
        ? old
        : { key: seenKey, cursor: previous ?? cursor, initial: cursor },
    );
    if (readPositions.size >= 200)
      readPositions.delete(readPositions.keys().next().value!);
    readPositions.set(seenKey, cursor);
  }, [cursor, roomId, seenKey, behind]);
  const target = useRef<number | undefined>(undefined);
  const gear = useRef<HTMLButtonElement>(null);
  function showSource(position: number) {
    target.current = position;
    page((n) => Math.max(n, messages.length - position));
    closePanel();
    requestAnimationFrame(() => requestAnimationFrame(focusTarget));
  }
  function focusTarget() {
    if (target.current === undefined) return false;
    const turn = bottom.current?.querySelector<HTMLElement>(
      `[data-position="${target.current}"]`,
    );
    target.current = undefined;
    if (!turn) return false;
    turn.focus({ preventScroll: true });
    turn.scrollIntoView({ block: "center" });
    return true;
  }
  function focusSource(event: Event) {
    if (focusTarget()) event.preventDefault();
  }
  const published = team.value?.messages;
  const localMessages = host?.messages;
  const ahead =
    localMessages && localMessages.length > (published?.length ?? 0);
  const messages =
    published && ahead
      ? published.concat(localMessages.slice(published.length))
      : (published ?? localMessages ?? noMessages);
  const timeline = host?.timeline ?? team.value?.timeline;
  const partial =
    host && (recovering || ahead)
      ? host.partial
      : (host?.partial ?? team.value?.partial);
  const deferredPartial = useDeferredValue(partial);
  const visiblePartial =
    partial && deferredPartial && partial.startsWith(deferredPartial)
      ? deferredPartial
      : partial;
  const toolsByPosition = useMemo(
    () => groupByPosition(timeline?.tools),
    [timeline?.tools],
  );
  const notesByPosition = useMemo(
    () => groupByPosition<NonNullable<Snapshot["notes"]>[number]>(),
    [],
  );
  const owner = room?.ownerId === scope.accountId;
  const { queue, dismiss } = usePromptQueue(
    team.value?.commands ?? host?.commands ?? [],
    owner ? `canvas-dismissed:${seenKey}` : undefined,
  );
  const files = useFileReferences(messages, team.value?.evidence);
  const unread =
    lastRead?.key === seenKey ? lastRead.initial - lastRead.cursor : 0;
  const firstNew = unread > 0 ? lastRead?.cursor : undefined;
  useEffect(() => {
    if (firstNew !== undefined)
      page((n) => Math.max(n, messages.length - firstNew));
  }, [firstNew, messages.length]);
  const peer = host?.connection === "peer";
  const external = usesOriginalControls(host);
  const nativeQueue = host?.connection === "queue";
  const canContinue = host?.source === "codex";
  const waiting = host?.control === "watch" && host.waitingForRelease;
  const direct = Boolean(
    host && host.control !== "watch" && (!roomId || !host.shareable),
  );
  const privateDelivery = nativeQueue && !roomId && host.pendingDelivery;
  const localPaused =
    direct &&
    (host?.state === "offline" ||
      (host?.state === "working" && !host.turnId && !external));
  const sharedPaused = !direct && (recovering || archived || !room);
  const editExpired = editing && editing.roomId !== roomId;
  const deliveryBlocked =
    localPaused || sharedPaused || editExpired || (privateDelivery && !editing);
  const canSend = direct
    ? host?.state === "idle" ||
      Boolean(host?.turnId) ||
      (external && host?.state === "working")
    : host?.control !== "watch" && !sharedPaused && room?.canPrompt;
  const keepDraft = Boolean(
    roomId &&
    host?.control !== "watch" &&
    ((writerRoom === roomId && (recovering || archived)) ||
      (host?.shareable && (!room || room.state === "offline") && !team.error)),
  );
  const showEditor = canSend || keepDraft || localPaused;
  const alignNoteComposer = Boolean(current && showEditor && side === "notes");
  useLayoutEffect(() => {
    const frame = canvasFrame.current;
    const footer = messageFooter.current;
    if (!alignNoteComposer || !frame || !footer) return;
    const property = "--canvas-message-footer-height";
    const align = () => {
      frame.style.setProperty(
        property,
        `${footer.getBoundingClientRect().height}px`,
      );
    };
    align();
    const resize = new ResizeObserver(align);
    resize.observe(footer, { box: "border-box" });
    return () => {
      resize.disconnect();
      frame.style.removeProperty(property);
    };
  }, [alignNoteComposer]);
  function connectionStatus() {
    if (host?.state === "offline")
      return "Local session disconnected. You can copy your draft.";
    if (editExpired || (!direct && archived))
      return "Sharing ended. You can copy your draft.";
    if (!direct && recovering) return connection || "Reconnecting…";
  }
  useLayoutEffect(() => {
    if (!focusMove.current || changing) return;
    const button = moveButton.current;
    const target = field.current ?? button;
    if (!target) return;
    if (
      document.activeElement === document.body ||
      document.activeElement === button
    ) {
      target.focus({ preventScroll: true });
      focusMove.current = !!waiting;
    } else focusMove.current = false;
  }, [changing, waiting, canSend, host?.control]);
  const addToDraft = useCallback(
    (value: string) => {
      write((old) => (old ? old + "\n" + value : value));
      setIntent(undefined);
      requestAnimationFrame(() => field.current?.focus());
    },
    [write, setIntent],
  );
  const inspectFiles = useCallback(
    (position: number) => {
      selectCitation(position);
      freeze(undefined);
      setSide("sources");
      setError("");
    },
    [selectCitation],
  );
  const closePanel = () => {
    show(undefined);
    selectCitation(undefined);
    freeze(undefined);
    setError("");
  };
  function inspect(next: Panel) {
    freeze(host);
    show(next);
    setError("");
  }
  const ready = Boolean(current);
  const hasPartial = Boolean(visiblePartial);
  useLayoutEffect(() => {
    const scroll = bottom.current;
    if (!scroll || !ready) return;
    viewportHeight.current = scroll.clientHeight;
    const resize = new ResizeObserver(() => {
      viewportHeight.current = scroll.clientHeight;
      followLatest(scroll);
    });
    resize.observe(scroll);
    for (const row of scroll.children) resize.observe(row);
    return () => resize.disconnect();
  }, [ready, messages.length, limit, hasPartial]);
  useLayoutEffect(() => {
    const scroll = bottom.current;
    if (scroll) followLatest(scroll);
  }, [
    messages.length,
    timeline,
    visiblePartial,
    queue.length,
    host?.approval?.id,
    team.value?.notes?.length,
  ]);
  const run: Run = async (action, extra = {}) => {
    if (busy) return false;
    setAction(action);
    setError("");
    try {
      const result = await live<Local>(scope, action, {
        ...selected,
        roomId,
        ...extra,
      });
      if (action === "move") local.replace(result);
      closePanel();
      if (action === "close") {
        back();
        return true;
      }
      if (["share", "end", "move", "cancel-move"].includes(action)) refresh();
      local.refresh();
      team.refresh();
      return true;
    } catch (e) {
      if (roomId && e instanceof CanvasError && e.kind === "connection") {
        team.recheck();
        setError(
          "Couldn’t confirm the change. Check the conversation before retrying.",
        );
      } else setError(sourceAccessMessage(String(e)));
      if (
        [
          "answer",
          "approve",
          "move",
          "cancel-move",
          "cancel-delivery",
        ].includes(action)
      )
        local.refresh();
      return false;
    } finally {
      setAction(undefined);
    }
  };
  async function saveSession(title: string, mode: string) {
    if (!host) throw new Error("Reopen the local session.");
    if (title !== host.title) {
      await live(scope, "rename", { ...selected, roomId, title });
      local.refresh();
      team.refresh();
      refresh();
    }
    if (mode) {
      await live(scope, "setting", {
        ...selected,
        setting: "permission",
        value: mode,
        confirmed: true,
      });
      local.refresh();
    }
  }
  async function applySettings(c: CanvasChanges) {
    if (!host) throw new Error("Reopen the local session.");
    const at = { ...selected, roomId };
    const blocked = Object.keys(c.roles).filter(
      (id) => c.roles[id] === "view" && !c.removed.includes(id),
    );
    const choice = { collaborate: host.shareable, blocked };
    const rolesChanged = settingsPeople.some(
      (p) => !c.removed.includes(p.userId) && c.roles[p.userId] !== p.role,
    );
    const options = {
      shareDetails: c.shareDetails,
      shareCatalog: c.shareCatalog,
    };
    const steps: [string, string, () => Promise<unknown>][] = [];
    if (c.title !== host.title)
      steps.push([
        "rename the canvas",
        "renamed",
        () => saveSession(c.title, ""),
      ]);
    if (roomId && !c.team) {
      steps.push([
        "stop sharing",
        "sharing stopped",
        () => live(scope, "end", { ...at, review: host.review }),
      ]);
    } else if (roomId) {
      for (const userId of c.removed) {
        const name =
          settingsPeople.find((p) => p.userId === userId)?.name ?? "someone";
        steps.push([
          `remove ${name}`,
          `${name} removed`,
          () => live(scope, "hide", { ...at, userId, hidden: true }),
        ]);
      }
      if (rolesChanged)
        steps.push([
          "change roles",
          "roles changed",
          async () => {
            await live(scope, "configure", { ...at, ...choice });
            changed(JSON.stringify([choice.collaborate, [...blocked].sort()]));
          },
        ]);
    } else if (!c.team) {
      if (host.pendingShare)
        steps.push([
          "keep it private",
          "kept private",
          () => live(scope, "cancel-share", at),
        ]);
    } else if (!host.messages.length) {
      steps.push([
        "share it",
        "sharing set",
        () => live(scope, "share-later", { ...at, ...choice, ...options }),
      ]);
    } else {
      steps.push([
        "share it",
        "shared",
        () =>
          live(scope, "share", {
            ...at,
            ...choice,
            ...options,
            review: host.review,
          }),
      ]);
    }
    const done: string[] = [];
    try {
      for (const [label, past, step] of steps) {
        try {
          await step();
        } catch (e) {
          const reason = sourceAccessMessage(String(e).replace(/^Error: /, ""));
          throw new Error(
            `Couldn’t ${label}. ${reason}${
              done.length ? ` Already done: ${done.join(", ")}.` : ""
            }`,
            { cause: e },
          );
        }
        done.push(past);
      }
    } finally {
      local.refresh();
      team.refresh();
      refresh();
    }
  }
  function startEdit(c: Command) {
    saved.current = text;
    savedImages.current = images;
    setImages(c.images ?? []);
    edit({ ...c, roomId });
    write(c.text);
    setIntent(undefined);
    requestAnimationFrame(() => field.current?.focus());
  }
  function discardEdit() {
    edit(undefined);
    write(saved.current);
    setImages(savedImages.current);
    setIntent(undefined);
  }
  async function submit(text: string, immediate = false) {
    if (!text.trim() || busy || !canSend || deliveryBlocked) return false;
    if (
      immediate &&
      (external ||
        current?.state !== "working" ||
        !current.turnId ||
        queue.some((c) =>
          ["steering", "claimed", "unknown"].includes(c.status),
        ))
    ) {
      setError("Wait for the current action to finish before steering.");
      return false;
    }
    const id =
      intent?.text === text && intent.images === images
        ? intent.id
        : createRequestId();
    setIntent({ id, text, images });
    const media = images.length || editing?.images?.length ? { images } : {};
    if (images.length && (peer || (!direct && !room?.supportsImages))) {
      setError("This session can only receive text here.");
      return false;
    }
    const ok = editing
      ? await run(direct ? "local-edit" : "edit", {
          id: editing.id,
          revision: editing.revision,
          text,
          ...media,
        })
      : direct
        ? !external && !immediate && (host?.turnId || queue.length) && !roomId
          ? await run("local-queue", { id, text, ...media })
          : await run("send", {
              text,
              ...media,
              turnId: external ? undefined : host?.turnId,
            })
        : await run("queue", {
            id,
            text,
            ...media,
            ...(immediate ? { turnId: current?.turnId } : {}),
          });
    if (ok) {
      write(editing ? saved.current : "");
      setImages(editing ? savedImages.current : []);
      edit(undefined);
      setIntent(undefined);
    }
    return ok;
  }
  async function sendNote(note: CanvasNote) {
    if (busy || !canSend || deliveryBlocked) return;
    const key = `${notesKey}:${note.id}`;
    const id = notePrompts.current.get(key) ?? createRequestId();
    if (!direct) notePrompts.current.set(key, id);
    const agentBusy =
      current?.state === "working" || current?.state === "approval";
    const ok = !direct
      ? await run("queue", { id, text: note.text })
      : !external && !roomId && (agentBusy || host?.turnId || queue.length)
        ? await run("local-queue", { id, text: note.text })
        : await run("send", {
            text: note.text,
            turnId: external ? undefined : host?.turnId,
          });
    if (ok) {
      notePrompts.current.delete(key);
      markSent((all) => [
        ...all.filter((n) => n.id !== note.id),
        { ...note, sentBy: me.name },
      ]);
    }
  }
  const failure = local.error ?? team.error;
  const warning = host?.warning || host?.error;
  if (!current)
    return (
      <div className="live-empty">
        <p role="status">
          {failure ?? (recovering ? "Reconnecting…" : "Opening conversation…")}
        </p>
        {failure && (
          <Button
            onClick={() => {
              local.refresh();
              team.refresh();
            }}
          >
            Try again
          </Button>
        )}
        <Button onClick={back}>Back to canvases</Button>
      </div>
    );
  const pendingCommands = queue.filter((c) => c.status === "queued");
  const latestMine = pendingCommands.reduce<Command | undefined>(
    (last, c) => (c.authorId === scope.accountId ? c : last),
    undefined,
  );
  const steering = "Steer";
  const steerReason = external
    ? "Steer from the original session."
    : current.state === "approval"
      ? "Steer after the owner reviews the request."
      : current.state !== "working" || !current.turnId
        ? "Steer is available while the agent is responding."
        : queue.some((item) =>
              ["steering", "claimed", "unknown"].includes(item.status),
            )
          ? "Wait for the previous prompt to be delivered before steering."
          : undefined;
  const controlled = host && host.control !== "watch";
  function readOnlyReason() {
    if (archived)
      return "Sharing has ended. The conversation remains in shared Sessions.";
    if (host?.state === "offline") return "The local session disconnected.";
    if (room?.state === "offline")
      return "Waiting for the host Mac to reconnect.";
    if (recovering) return connection || "Reconnecting…";
    if (host?.control === "watch" || approval) return null;
    if (room?.state === "approval")
      return `Waiting for ${room.ownerName || "the owner"} to approve`;
    return "Watch only";
  }
  const notice = showEditor ? null : readOnlyReason();
  const requestDialog =
    panel !== "approve" ||
    (currentRequest && !currentRequest.questions?.length);
  const settingsPeople: Person[] = room
    ? (room.members ?? [])
        .filter(
          (p) =>
            !p.hidden &&
            p.userId !== room.ownerId &&
            (!host || p.userId !== scope.accountId),
        )
        .map((p) => ({
          userId: p.userId,
          name:
            host || p.userId !== scope.accountId ? p.name : `${p.name} (you)`,
          role: (
            host
              ? room.collaborate && !(room.blocked ?? []).includes(p.userId)
              : p.canPrompt
          )
            ? "prompt"
            : "view",
          removable: p.canHide,
        }))
    : members
        .filter((p) => p.userId !== scope.accountId)
        .map((p) => ({
          userId: p.userId,
          name: p.name,
          role: host?.pendingBlocked?.includes(p.userId) ? "view" : "prompt",
        }));
  function openSetting(action: "end" | "close") {
    showSettings(false);
    requestAnimationFrame(() => {
      gear.current?.focus();
      inspect(action);
    });
  }
  const headerActions = (
    <div className="canvas-header-actions">
      <Button
        size="sm"
        className="canvas-header-button"
        aria-pressed={side === "notes"}
        aria-label={unseenMention ? "Notes, new mention" : "Notes"}
        onClick={() => setSide(side === "notes" ? undefined : "notes")}
      >
        <Icon icon={FileTextIcon} size="sm" />
        Notes
        {unseenMention && <span className="canvas-dot" aria-hidden="true" />}
      </Button>
      {(host || room) && !archived && (
        <Button
          size="sm"
          ref={gear}
          className="canvas-header-button canvas-gear"
          aria-label="Canvas settings"
          title="Canvas settings"
          disabled={busy}
          onClick={() => showSettings(true)}
        >
          <Icon icon={SettingsIcon} size="sm" />
        </Button>
      )}
    </div>
  );
  const heading = (
    <strong className="canvas-title" title={current.title}>
      {current.title}
    </strong>
  );
  return (
    <div
      ref={canvasFrame}
      className="canvas-frame"
      data-panel={side ?? undefined}
    >
      <section
        ref={chat}
        tabIndex={-1}
        className="live-chat"
        aria-label={current.title}
      >
        {slots ? (
          <>
            {createPortal(heading, slots.title)}
            {createPortal(headerActions, slots.actions)}
          </>
        ) : (
          <header className="live-heading">
            <div>{heading}</div>
            {headerActions}
          </header>
        )}
        {(failure || warning || (!panel && error)) && (
          <p className="live-notice" role="alert">
            {error || failure || (warning && sourceAccessMessage(warning))}
          </p>
        )}
        <div
          className="live-transcript"
          ref={bottom}
          onScroll={({ currentTarget: t }) => {
            if (t.clientHeight !== viewportHeight.current) return;
            const movingUp = t.scrollTop < lastScrollTop.current;
            const nearBottom =
              t.scrollHeight - t.clientHeight - t.scrollTop < 48;
            follow.current = nearBottom || (follow.current && !movingUp);
            lastScrollTop.current = t.scrollTop;
            markBehind(!follow.current);
          }}
        >
          {messages.length > limit && (
            <Button
              size="sm"
              onClick={() => {
                const scroll = bottom.current;
                const offset = scroll && scroll.scrollHeight - scroll.scrollTop;
                page((n) => n + 80);
                requestAnimationFrame(() => {
                  if (scroll && offset)
                    scroll.scrollTop = scroll.scrollHeight - offset;
                });
              }}
            >
              Show earlier messages
            </Button>
          )}
          {!messages.length && (
            <div className="live-empty live-start">
              <ThenceeMark />
              <h2>What should we work on?</h2>
            </div>
          )}
          <TranscriptHistory
            messages={messages}
            localId={host?.localId}
            localMessages={host?.messages}
            limit={limit}
            tools={toolsByPosition}
            notes={notesByPosition}
            scope={scope}
            roomId={team.value?.room.roomId}
            canNote={false}
            addToDraft={canSend && !editing && !busy ? addToDraft : undefined}
            refresh={team.refresh}
            inspectFiles={inspectFiles}
            assistantName={sourceName(current.source)}
            ownerId={room?.ownerId || scope.accountId}
            roomOwnerName={room?.ownerName}
            archived={archived}
            newFrom={unread > 0 ? lastRead?.cursor : undefined}
          />
          <ToolRows
            rows={toolsByPosition.get(messages.length)}
            ended={archived}
          />
          {visiblePartial && (
            <Bubble
              name={sourceName(current.source)}
              message={{ role: "assistant", text: visiblePartial }}
            />
          )}
        </div>
        {approval?.questions?.length ? (
          <PlanQuestions
            inline
            key={approval.id}
            questions={approval.questions}
            busy={busy}
            error={error}
            onClose={() => undefined}
            respond={(reply) =>
              void run("answer", { id: approval.id, ...reply })
            }
          />
        ) : approval ? (
          <div
            className="canvas-request"
            role="group"
            aria-label="Permission request"
          >
            <div className="canvas-request-title">
              <Icon icon={TerminalIcon} size="sm" />
              {sourceName(current.source)} wants your permission
            </div>
            {approval.description && <pre>{approval.description}</pre>}
            <div className="canvas-request-foot">
              <span>
                {host?.folder ? "In " + folderDisplayName(host.folder) : ""}
              </span>
              <Button
                size="sm"
                disabled={busy}
                onClick={() =>
                  void run("approve", {
                    review: host?.review,
                    id: approval.id,
                    allow: false,
                  })
                }
              >
                Deny
              </Button>
              <Button
                size="sm"
                variant="primary"
                disabled={busy}
                onClick={() =>
                  void run("approve", {
                    review: host?.review,
                    id: approval.id,
                    allow: true,
                  })
                }
              >
                Allow once
              </Button>
            </div>
          </div>
        ) : (
          canSend &&
          room?.state === "approval" && (
            <p className="canvas-waiting" role="status">
              Waiting for {room.ownerName || "the owner"} to approve
            </p>
          )
        )}
        <div className="live-dock-wrap">
          <div className="session-dock">
            {(room || direct) && queue.length > 0 && (
              <div className="session-tray">
                <ol aria-label="Message queue">
                  {queue.map((c) => {
                    const mine = c.authorId === scope.accountId;
                    const pending =
                      c.status === "queued" ||
                      c.status === "steering" ||
                      (direct && c.status === "failed");
                    const manage = pending && (mine || owner);
                    const change = (action: string, other = {}) =>
                      void run(direct ? "local-" + action : action, {
                        id: c.id,
                        revision: c.revision,
                        ...other,
                      });
                    const canSteer =
                      editing?.id !== c.id &&
                      manage &&
                      (direct || canSend) &&
                      !steerReason &&
                      c.status === "queued";
                    return (
                      <QueueLine
                        key={c.id}
                        text={c.text}
                        images={c.images}
                        steerReason={
                          !external &&
                          manage &&
                          c.status === "queued" &&
                          (direct || room?.canPrompt)
                            ? editing?.id === c.id
                              ? "Save your edit before steering."
                              : steerReason
                            : undefined
                        }
                        author={c.authorName}
                        status={c.status === "queued" ? null : c.status}
                        busy={busy || sharedPaused}
                        steerLabel={steering}
                        first={pendingCommands[0] === c}
                        last={pendingCommands[pendingCommands.length - 1] === c}
                        edit={
                          mine && pending && !editing
                            ? () => startEdit(c)
                            : undefined
                        }
                        cancel={manage ? () => change("cancel") : undefined}
                        dismiss={
                          owner && c.status === "expired"
                            ? () => {
                                dismiss(c.id);
                                (field.current ?? chat.current)?.focus({
                                  preventScroll: true,
                                });
                              }
                            : undefined
                        }
                        move={
                          editing?.id !== c.id &&
                          manage &&
                          c.status === "queued" &&
                          (direct || room?.canPrompt)
                            ? (direction) => change("reorder", { direction })
                            : undefined
                        }
                        steer={
                          canSteer
                            ? () => change("steer", { turnId: current.turnId })
                            : undefined
                        }
                      >
                        {mine &&
                          !direct &&
                          ["expired", "failed"].includes(c.status) &&
                          canSend && (
                            <Button
                              size="sm"
                              disabled={
                                busy || Boolean(text) || images.length > 0
                              }
                              onClick={() => {
                                edit(undefined);
                                write(c.text);
                                setImages(c.images ?? []);
                                setIntent(undefined);
                              }}
                            >
                              Use text as draft
                            </Button>
                          )}
                        {host && c.status === "unknown" && (
                          <>
                            <Button
                              size="sm"
                              disabled={busy || sharedPaused}
                              onClick={() =>
                                change("resolve", { status: "sent" })
                              }
                            >
                              Mark sent
                            </Button>
                            <Button
                              size="sm"
                              disabled={busy || sharedPaused}
                              onClick={() =>
                                change("resolve", { status: "failed" })
                              }
                            >
                              Mark failed
                            </Button>
                          </>
                        )}
                      </QueueLine>
                    );
                  })}
                </ol>
              </div>
            )}
            {showEditor ? (
              <Composer
                footerRef={messageFooter}
                connectionStatus={connectionStatus()}
                field={field}
                text={text}
                write={(value) => {
                  write(value);
                  setIntent(undefined);
                }}
                send={submit}
                working={
                  !external &&
                  (current.state === "working" || current.state === "approval")
                }
                source={current.source}
                peer={peer}
                pendingDelivery={host?.pendingDelivery}
                deliveryBlocked={deliveryBlocked}
                nativeQueue={
                  nativeQueue
                    ? {
                        paused: !!host.deliveryPaused,
                        cancel: !roomId
                          ? () => void run("cancel-delivery")
                          : undefined,
                      }
                    : undefined
                }
                allowImages={!peer && (direct || !!room?.supportsImages)}
                images={images}
                reading={reading}
                readFiles={readFiles}
                setImages={setImages}
                steerReason={steerReason}
                editLast={latestMine ? () => startEdit(latestMine) : undefined}
                discard={discardEdit}
                busy={busy}
                label="Message"
                placeholder={
                  editing
                    ? "Edit queued message"
                    : "Work with " + sourceName(current.source)
                }
                action={
                  editing
                    ? "Save edit"
                    : direct
                      ? !external && (host?.turnId || queue.length)
                        ? roomId
                          ? steering
                          : "Queue"
                        : "Send"
                      : room?.state === "idle"
                        ? "Send"
                        : "Queue"
                }
                stop={
                  controlled && !external && host.turnId
                    ? () => void run("interrupt")
                    : undefined
                }
                permission={current.permissionMode}
                timeline={timeline}
                files={files}
                contextCatalog={host?.catalog ?? team.value?.catalog}
                options={
                  controlled && !external
                    ? (section) =>
                        live<Options>(scope, "options", {
                          ...selected,
                          section,
                        })
                    : undefined
                }
                configure={
                  controlled && !external && host.state === "idle"
                    ? (setting, value) =>
                        run("setting", {
                          setting,
                          value,
                          confirmed: setting === "permission",
                        })
                    : undefined
                }
                edit={
                  editing && (
                    <>
                      Editing queued prompt
                      <Button
                        size="sm"
                        variant="tertiary"
                        disabled={busy}
                        onClick={discardEdit}
                      >
                        Discard edit
                      </Button>
                    </>
                  )
                }
                folder={host?.folder && folderDisplayName(host.folder)}
              />
            ) : notice ? (
              <p className="live-notice" role="status">
                {notice}
              </p>
            ) : null}
          </div>
        </div>
        {host && !controlled && (
          <Button
            ref={moveButton}
            className="live-continue"
            variant={waiting ? "secondary" : "primary"}
            disabled={busy || (!waiting && !host.messages.length)}
            title={
              !host.messages.length
                ? "Waiting for the first saved message"
                : canContinue && host.sourceTurnId
                  ? "Stop this reply if possible. Otherwise, fork while the original keeps running."
                  : undefined
            }
            onClick={(event) => {
              event.currentTarget.focus({ preventScroll: true });
              focusMove.current = true;
              if (waiting) void run("cancel-move");
              else
                void run("move", {
                  review: host.review,
                  ...(canContinue
                    ? {
                        allowContinuation: true,
                        interruptTurnId: host.sourceTurnId,
                      }
                    : {}),
                });
            }}
          >
            {waiting
              ? "Cancel move"
              : moving
                ? "Moving…"
                : canContinue
                  ? "Continue here"
                  : "Move session"}
            {!waiting && !moving && <Icon icon={ArrowRightIcon} size="sm" />}
          </Button>
        )}
        {(host || room) && settings && (
          <CanvasSettings
            title={(host ?? current).title}
            owner={!!host}
            ownerName={room?.ownerName}
            people={settingsPeople}
            shared={Boolean(roomId)}
            pending={Boolean(host?.pendingShare && !roomId)}
            canShare={canShare}
            locked={
              host && !host.shareable
                ? `Started in ${sourceName(host.source)}. Move it here to let teammates prompt.`
                : undefined
            }
            catalog={Boolean(
              host && host.control !== "watch" && !usesOriginalControls(host),
            )}
            shareDetails={Boolean(host?.shareDetails)}
            shareCatalog={host?.shareCatalog ?? true}
            disabledReason={
              waiting ? "Finish or cancel the move before editing." : undefined
            }
            shareBlocked={
              privateDelivery
                ? "Wait for delivery or cancel the message before sharing."
                : undefined
            }
            close={() => showSettings(false)}
            apply={applySettings}
            closeCanvas={
              !roomId && host ? () => openSetting("close") : undefined
            }
          />
        )}
        {panel === "approve" && !!currentRequest?.questions?.length && (
          <PlanQuestions
            key={currentRequest.id}
            questions={currentRequest.questions}
            busy={busy}
            error={error}
            onClose={closePanel}
            respond={(reply) =>
              void run("answer", { id: currentRequest.id, ...reply })
            }
          />
        )}
        {preview && panel && panel !== "files" && requestDialog && (
          <Modal
            className="live-dialog"
            fullWidthError
            title={
              {
                close: "Close local session?",
                end: "End sharing?",
                approve: "Review tool request",
              }[panel]
            }
            onClose={() => {
              if (!busy) closePanel();
            }}
            closeDisabled={busy}
            error={error}
            footer={
              <>
                {panel === "approve" && (
                  <Button
                    disabled={busy}
                    onClick={() =>
                      void run("approve", {
                        id: preview.approval?.id,
                        allow: false,
                      })
                    }
                  >
                    Deny
                  </Button>
                )}
                <Button
                  variant="primary"
                  data-danger={panel !== "approve" || undefined}
                  disabled={busy}
                  onClick={() =>
                    void run(panel, {
                      review: preview.review,
                      ...(panel === "approve"
                        ? { id: preview.approval?.id, allow: true }
                        : {}),
                    })
                  }
                >
                  {
                    {
                      close: "Close session",
                      end: "End sharing",
                      approve: "Allow once",
                    }[panel]
                  }
                </Button>
              </>
            }
          >
            <div className="live-form">
              {panel !== "approve" && <strong>{preview.title}</strong>}
              {panel === "approve" && (
                <pre>{preview.approval?.description}</pre>
              )}
              {panel === "end" && (
                <>
                  <p>
                    Stop sharing and cancel pending messages. Your local session
                    stays open. The saved copy remains in Sessions.
                  </p>
                  <details className="live-disclosure">
                    <summary>
                      Session summary
                      <ChevronRightIcon size={15} />
                    </summary>
                    <Recap snapshot={team.value} from={0} />
                  </details>
                </>
              )}
              {panel === "close" && (
                <>
                  <p>
                    {controlled && !preview.connection
                      ? "This stops the local agent and any work in progress."
                      : "The original session will keep running."}
                  </p>
                  {(privateDelivery || !!preview.commands?.length) && (
                    <p>Unsent prompts will be discarded.</p>
                  )}
                </>
              )}
            </div>
          </Modal>
        )}
      </section>
      {side && (
        <CanvasPanel
          tab={side}
          select={setSide}
          close={() => {
            setSide(undefined);
            selectCitation(undefined);
          }}
          notes={
            <NotesTab
              key={notesKey}
              shared={Boolean(roomId) && !archived && !!team.value?.canNote}
              composer={noteDraft}
              notes={notes}
              people={people}
              me={me}
              owner={(room?.ownerId ?? scope.accountId) === scope.accountId}
              canPrompt={Boolean(canSend) && !deliveryBlocked}
              busy={busy || recovering}
              send={(note) => void sendNote(note)}
            />
          }
          sources={
            <SessionSources
              inline
              open
              onOpenChange={() => undefined}
              onCloseAutoFocus={focusSource}
              files={files}
              messages={messages}
              citation={citation}
              scope={scope}
              snapshot={team.value}
              host={host}
              refresh={team.refresh}
              jump={showSource}
              ask={
                canSend && !editing && !busy
                  ? (question) => addToDraft(question)
                  : undefined
              }
            />
          }
        />
      )}
    </div>
  );
}

function Recap({ snapshot, from }: { snapshot?: Snapshot; from: number }) {
  if (!snapshot) return null;
  const rows = snapshot.messages.slice(from);
  const prompts = rows.filter((m) => m.role === "user");
  const last = prompts[prompts.length - 1];
  const files = [...new Set(rows.flatMap((m) => m.files ?? []))];
  const remaining = snapshot.commands.filter((c) =>
    ["unknown", "claimed", "queued", "steering"].includes(c.status),
  ).length;
  return (
    <div className="live-form">
      {last && (
        <p>
          <strong>
            Latest request · {last.authorName ?? snapshot.room.ownerName}
          </strong>
          <br />
          {last.text.slice(0, 320)}
          {last.text.length > 320 ? "…" : ""}
        </p>
      )}
      {files.length > 0 && (
        <p>
          <strong>Referenced files</strong>
          <br />
          {files.slice(0, 6).join(", ")}
          {files.length > 6 ? ` and ${files.length - 6} more` : ""}
        </p>
      )}
      {remaining > 0 && <p>Pending or unconfirmed messages · {remaining}</p>}
      {snapshot.room.state === "approval" && (
        <p>The agent needs the owner’s input.</p>
      )}
    </div>
  );
}

function ThenceeMark() {
  const mask = useId();
  const path =
    "M40.5 3H115.5C136.212 3 153 19.7879 153 40.5V115.5C153 136.212 136.212 153 115.5 153H40.5C19.7879 153 3 136.212 3 115.5V40.5C3 19.7879 19.7879 3 40.5 3ZM86.0357 78C81.596 78 78 81.596 78 86.0357V123.536C78 127.975 81.596 131.571 86.0357 131.571H115.5C124.373 131.571 131.571 124.373 131.571 115.5V101.839C131.571 96.8638 129.596 92.096 126.08 88.5804L120.991 83.4911C117.475 79.9754 112.708 78 107.732 78H86.0357Z";
  return (
    <svg
      className="live-start-mark"
      viewBox="-6 -6 168 168"
      fill="none"
      aria-hidden
    >
      <mask
        id={mask}
        maskUnits="userSpaceOnUse"
        x="-6"
        y="-6"
        width="168"
        height="168"
      >
        <rect fill="white" x="-6" y="-6" width="168" height="168" />
        <path d={path} fill="black" fillRule="evenodd" clipRule="evenodd" />
      </mask>
      <path
        d={path}
        stroke="currentColor"
        strokeWidth="12"
        mask={`url(#${mask})`}
      />
    </svg>
  );
}
