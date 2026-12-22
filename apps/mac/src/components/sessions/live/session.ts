import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import { replaceEqualDeep } from "@tanstack/react-query";
import { listen } from "@tauri-apps/api/event";
import { createRequestId } from "../../../lib/request-id.js";
import { invoke } from "../../platform/product-command.js";

export type Account = { accountId: string; serviceOrigin: string };
export type Scope = Account & { projectId: string };
export type Provider = "claude" | "codex";
export type Message = {
  images?: string[];
  role: "assistant" | "user";
  text: string;
  authorName?: string;
  authorId?: string;
  files?: string[];
};
export type Command = {
  images?: string[];
  id: string;
  revision: number;
  authorId: string;
  authorName: string;
  text: string;
  status:
    | "queued"
    | "steering"
    | "claimed"
    | "unknown"
    | "sent"
    | "canceled"
    | "expired"
    | "failed";
  dueAt?: string;
};
type Connection = {
  source: Provider;
  title: string;
  state: "idle" | "working" | "approval" | "offline" | "ended";
  control: "watch" | "steer" | "redirect";
  turnId?: string;
  accountMode?: string;
  permissionMode?: string;
  activity?: string;
};
export type Room = Connection & {
  supportsImages?: boolean;
  roomId: string;
  ownerName: string;
  ownerId: string;
  canPrompt: boolean;
  collaborate: boolean;
  blocked?: string[];
  members?: {
    userId: string;
    name: string;
    canPrompt: boolean;
    hidden?: boolean;
    canHide?: boolean;
  }[];
};
export type Evidence = {
  path: string;
  revision: string;
  position: number;
  kind: "excerpt" | "diff";
  text: string;
  line: number;
};
export type Snapshot = {
  catalog?: import("./live-controls.js").LiveCatalog;
  catalogRevision?: string;
  timeline?: import("./live-controls.js").Timeline;
  participants?: { userId: string; name: string }[];
  canNote?: boolean;
  notes?: {
    id: string;
    position: number;
    text: string;
    authorId?: string;
    authorName: string;
  }[];
  evidence?: (Evidence & { id: string })[];
  room: Room;
  messages: Message[];
  partial?: string;
  commands: Command[];
  cursor: number;
};
export type PlanQuestion = {
  id: string;
  header: string;
  question: string;
  options: { label: string; description?: string }[];
  multiSelect: boolean;
  allowOther: boolean;
  secret?: boolean;
};
export type Local = Connection & {
  catalog?: import("./live-controls.js").LiveCatalog;
  catalogRevision?: string;
  pendingShare?: boolean;
  shareDetails?: boolean;
  shareCatalog?: boolean;
  pendingBlocked?: string[];
  timeline?: import("./live-controls.js").Timeline;
  integrations?: boolean;
  commands?: Command[];
  localId: string;
  running?: boolean;
  folder?: string;
  continued?: boolean;
  sourceTurnId?: string | null;
  forkedMidTurn?: boolean;
  connection?: "shared" | "peer" | "queue" | null;
  deliveryPaused?: boolean;
  pendingDelivery?: boolean;
  waitingForRelease?: boolean;
  roomId?: string;
  shareable: boolean;
  review: string;
  messages: Message[];
  partial?: string;
  approval?: { id: string; description: string; questions?: PlanQuestion[] };
  reconnecting?: boolean;
  warning?: string;
  error?: string;
};
export function usesOriginalControls(host?: Local) {
  return host?.connection === "peer" || host?.connection === "queue";
}

export type Directory = {
  open: Pick<
    Local,
    "localId" | "title" | "source" | "roomId" | "running" | "continued"
  >[];
  sessions: {
    resourceId: string;
    title: string;
    source: Provider;
    observed: boolean;
    updatedAt?: string;
  }[];
  errors: string[];
  refreshPending?: boolean;
};
export type Selection =
  { localId: string; roomId?: never } | { roomId: string; localId?: never };
export type Alert = Pick<Command, "id" | "revision" | "authorName" | "text"> & {
  roomId: string;
  projectId: string;
  title: string;
  imageCount?: number;
  expires: number;
};

function displayName(value: string) {
  return /^(?:Member [a-f0-9]{8}|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/i.test(
    value,
  )
    ? "Teammate"
    : value;
}

export class CanvasError extends Error {
  constructor(
    readonly kind: "connection" | "cursor",
    message: string,
  ) {
    super(message);
    this.name = "CanvasError";
  }
}

export async function live<T>(
  scope: Scope | Account,
  action: string,
  data: Record<string, unknown> = {},
) {
  const result = await invoke<T>("live_command", {
    action,
    input: { ...data, ...scope },
  }).catch((cause: unknown) => {
    if (
      cause &&
      typeof cause === "object" &&
      "kind" in cause &&
      (cause.kind === "connection" || cause.kind === "cursor") &&
      "message" in cause &&
      typeof cause.message === "string"
    )
      throw new CanvasError(cause.kind, cause.message);
    throw cause;
  });
  if (["list", "alerts", "read"].includes(action)) {
    const snapshot = result as Partial<Snapshot> & { rooms?: Room[] };
    for (const room of snapshot.rooms ??
      (snapshot.room ? [snapshot.room] : [])) {
      room.ownerName = displayName(room.ownerName);
      for (const member of room.members ?? [])
        member.name = displayName(member.name);
    }
    for (const p of snapshot.participants ?? []) p.name = displayName(p.name);
    for (const row of [
      ...(snapshot.commands ?? []),
      ...(snapshot.messages ?? []),
      ...(snapshot.notes ?? []),
      ...(Array.isArray(result) ? (result as Alert[]) : []),
    ]) {
      if (row.authorName) row.authorName = displayName(row.authorName);
    }
  }
  if (["share", "end", "cancel"].includes(action)) notify({ kind: "alerts" });
  return result;
}

type Feed = "team" | "local" | "alerts" | "catalog";
type Invalidation = { projectId?: string; kind: Feed | "lost" | "unavailable" };
const listeners = new Set<(event: Invalidation) => void>();
function notify(event: Invalidation) {
  for (const receive of listeners) receive(event);
}

export function useLiveEvents() {
  useEffect(() => {
    let active = true;
    const cleanup = listen<Invalidation>("live-change", ({ payload }) => {
      if (active) notify(payload);
    })
      .then((stop) => {
        if (active) {
          notify({ kind: "alerts" });
          notify({ kind: "team" });
          notify({ kind: "local" });
        }
        return stop;
      })
      .catch(() => undefined);
    return () => {
      active = false;
      void cleanup.then((stop) => stop?.());
    };
  }, []);
}

export function useSubscription(
  { projectId, accountId, serviceOrigin }: Scope,
  catalog = true,
) {
  const [status, show] = useState("");
  useEffect(() => {
    const scope = { projectId, accountId, serviceOrigin };
    const input = { subscription: createRequestId(), catalog };
    let active = true;
    const receive = (event: Invalidation) => {
      if (event.projectId !== projectId) return;
      if (event.kind === "lost") show("Reconnecting…");
      if (event.kind === "unavailable") show("Team sharing is unavailable.");
      if (event.kind === "team") show("");
    };
    listeners.add(receive);
    const start = live(scope, "subscribe", input).catch(() => {
      if (active) show("Team sharing is unavailable.");
    });
    return () => {
      listeners.delete(receive);
      active = false;
      void start.then(() => live(scope, "unsubscribe", input)).catch(() => {});
    };
  }, [projectId, accountId, serviceOrigin, catalog]);
  return status;
}

export function useFeed<T>(
  load: (last: T | undefined) => Promise<T>,
  kind: Feed,
  key: string | undefined,
  projectId?: string,
  { initial, offline = false }: { initial?: T; offline?: boolean } = {},
) {
  const [result, set] = useState<
    | {
        key: string;
        value?: T;
        error?: string;
        reconnecting?: boolean;
      }
    | undefined
  >(() => (key && initial ? { key, value: initial } : undefined));
  const reconnect = useCallback(() => {
    if (!key) return;
    set((previous) => ({
      key,
      value: previous?.key === key ? previous.value : undefined,
      reconnecting: true,
    }));
  }, [key]);
  const read = useEffectEvent((last: T | undefined) => ({
    response: load(last),
    reconnecting: offline,
  }));
  const disconnected = useRef<string | undefined>(undefined);
  const [revision, bump] = useState(0);
  useEffect(() => {
    if (!key) return;
    const currentKey = key;
    let active = true;
    let loading = false;
    let dirty = false;
    let interrupted = false;
    const waitingForStream = () => disconnected.current === currentKey;
    let backoff = 0;
    let last: T | undefined;
    let timer: number | undefined;
    async function refresh() {
      if (!active || loading || waitingForStream()) return;
      dirty = false;
      interrupted = false;
      loading = true;
      try {
        const { response, reconnecting } = read(last);
        const next = await response;
        if (interrupted) return;
        backoff = 0;
        last = next;
        if (active)
          set((previous) => {
            const value =
              previous?.key === currentKey
                ? replaceEqualDeep(previous.value, next)
                : next;
            return previous?.key === currentKey &&
              previous.value === value &&
              previous.reconnecting === reconnecting &&
              previous.error === undefined
              ? previous
              : { key: currentKey, value, reconnecting };
          });
      } catch (error) {
        if (!active) return;
        if (
          kind === "team" &&
          error instanceof CanvasError &&
          error.kind === "connection"
        ) {
          reconnect();
          backoff = Math.min(backoff ? backoff * 2 : 500, 8000);
          dirty = true;
        } else {
          last = undefined;
          backoff = 0;
          set({ key: currentKey, error: String(error) });
        }
      } finally {
        loading = false;
        if (active && dirty) schedule();
      }
    }
    function schedule() {
      dirty = true;
      if (loading || waitingForStream() || timer !== undefined) return;
      timer = window.setTimeout(
        () => {
          timer = undefined;
          void refresh();
        },
        backoff || (kind === "catalog" ? 65 : kind === "team" ? 100 : 0),
      );
    }
    const receive = (event: Invalidation) => {
      if (projectId && event.projectId && event.projectId !== projectId) return;
      if (kind === "team" && event.kind === "lost") {
        interrupted = true;
        disconnected.current = currentKey;
        window.clearTimeout(timer);
        timer = undefined;
        reconnect();
        return;
      }
      if (
        event.kind !== kind &&
        !(kind === "team" && event.kind === "unavailable")
      )
        return;
      if (waitingForStream()) {
        disconnected.current = undefined;
        backoff = 0;
      }
      schedule();
    };
    listeners.add(receive);
    void refresh();
    return () => {
      active = false;
      listeners.delete(receive);
      window.clearTimeout(timer);
    };
  }, [key, kind, projectId, revision, reconnect]);
  const refresh = useCallback(() => bump((i) => i + 1), []);
  const recheck = useCallback(() => {
    reconnect();
    refresh();
  }, [reconnect, refresh]);
  const replace = useCallback(
    (value: T) => {
      if (key) set({ key, value });
    },
    [key],
  );
  return {
    ...(result?.key === key ? result : undefined),
    refresh,
    recheck,
    replace,
  };
}

export function extend(previous: Snapshot | undefined, delta: Snapshot) {
  const messages = [...(previous?.messages ?? []), ...delta.messages];
  if (
    messages.length !== delta.cursor ||
    (previous && previous.room.roomId !== delta.room.roomId)
  )
    throw new Error("Refreshing the shared conversation…");
  const catalog =
    delta.catalog ??
    (delta.catalogRevision &&
    delta.catalogRevision === previous?.catalogRevision
      ? previous?.catalog
      : undefined);
  return { ...delta, messages, catalog };
}

export async function readConversation(
  scope: Scope,
  roomId: string,
  last?: Snapshot,
): Promise<Snapshot> {
  const read = (cursor: number) =>
    live<Snapshot>(scope, "read", {
      roomId,
      cursor,
      ...(cursor && last?.catalog && last.catalogRevision
        ? { catalogRevision: last.catalogRevision }
        : {}),
    });
  if (last?.cursor && last.room.roomId === roomId) {
    const delta = await read(last.cursor).catch((error: unknown) => {
      if (!(error instanceof CanvasError) || error.kind !== "cursor")
        throw error;
    });
    if (
      delta &&
      delta.room.roomId === roomId &&
      delta.messages.length + last.cursor === delta.cursor
    )
      return extend(last, delta);
  }
  const checkpoint = await read(0);
  if (checkpoint.room.roomId !== roomId)
    throw new Error("The shared session changed. Reopen Canvas.");
  return extend(undefined, checkpoint);
}
