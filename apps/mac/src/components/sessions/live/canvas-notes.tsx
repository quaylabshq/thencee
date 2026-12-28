import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ArrowUp,
  CheckIcon,
  LoaderCircle,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { createRequestId } from "../../../lib/request-id.js";
import { sourceAccessMessage } from "../../../lib/source-access.js";
import { Button } from "../../ui/button.js";
import { IconButton } from "../../ui/icon-button.js";
import { ItemMenuButton } from "../../ui/item-menu.js";
import { memberInitials, Sender } from "./sender.js";

export type CanvasNote = {
  id: string;
  authorId: string;
  authorName: string;
  text: string;
  at?: number;
  sentBy?: string;
};

export type Person = { userId: string; name: string };

const changed = "canvas-notes-changed";

function read(key: string): CanvasNote[] {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

export function useCanvasNotes(key: string | undefined) {
  const [notes, setNotes] = useState<CanvasNote[]>(() =>
    key ? read(key) : [],
  );
  useEffect(() => {
    if (!key) return setNotes([]);
    setNotes(read(key));
    const update = (event: Event) => {
      const other =
        (event as CustomEvent<string>).detail ?? (event as StorageEvent).key;
      if (other === key) setNotes(read(key));
    };
    window.addEventListener(changed, update);
    window.addEventListener("storage", update);
    return () => {
      window.removeEventListener(changed, update);
      window.removeEventListener("storage", update);
    };
  }, [key]);
  const save = useCallback(
    (change: (old: CanvasNote[]) => CanvasNote[]) => {
      if (!key) return;
      const value = change(read(key));
      localStorage.setItem(key, JSON.stringify(value));
      window.dispatchEvent(new CustomEvent(changed, { detail: key }));
    },
    [key],
  );
  return { notes, save };
}

export function mentions(note: CanvasNote, name: string) {
  const first = name.trim().split(/\s+/)[0];
  if (!first) return false;
  return new RegExp(`(^|\\s)@${escape(first)}\\b`, "i").test(note.text);
}

function escape(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function time(at: number) {
  return new Date(at).toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
  });
}

function NoteText({ text, people }: { text: string; people: Person[] }) {
  const names = people
    .map((p) => p.name.trim().split(/\s+/)[0])
    .filter(Boolean)
    .map(escape);
  if (!names.length) return <>{text}</>;
  const parts = text.split(new RegExp(`(@(?:${names.join("|")})\\b)`, "gi"));
  return (
    <>
      {parts.map((part, i) => {
        const at = parts.slice(0, i).join("").length;
        return i % 2 ? <strong key={`${at}:${part}`}>{part}</strong> : part;
      })}
    </>
  );
}

type NoteRequest = { id: string; position: number; text: string };

export function useNoteDraft(
  key: string | undefined,
  notes: CanvasNote[],
  cursor: number | undefined,
  write: (note: NoteRequest) => Promise<void>,
) {
  const [draft, setDraft] = useState<{
    key: string;
    text: string;
    request?: NoteRequest;
    error?: string;
  }>();
  const current = draft?.key === key ? draft : undefined;
  const saving = !!current?.request && current.error === undefined;
  const canAdd = !!cursor && !!current && !!current.text.trim() && !saving;
  useEffect(() => {
    if (!draft) return;
    const id = draft.request?.id;
    if (draft.key !== key || (id && notes.some((note) => note.id === id)))
      setDraft((value) => (value === draft ? undefined : value));
  }, [draft, key, notes]);

  async function add() {
    if (!canAdd) return;
    const request = current.request ?? {
      id: createRequestId(),
      position: cursor - 1,
      text: current.text.trim(),
    };
    const attempt = { key: current.key, text: current.text, request };
    setDraft(attempt);
    try {
      await write(request);
      setDraft((value) => (value === attempt ? undefined : value));
    } catch (e) {
      const error = sourceAccessMessage(String(e).replace(/^Error: /, ""));
      setDraft((value) => (value === attempt ? { ...attempt, error } : value));
    }
  }

  return {
    text: current?.text ?? "",
    edit: (text: string) => {
      if (key) setDraft({ key, text });
    },
    error: current?.error,
    saving,
    canAdd,
    add,
  };
}

export function NotesTab({
  shared,
  composer,
  notes,
  people,
  me,
  owner,
  canPrompt,
  busy,
  send,
  remove,
}: {
  shared: boolean;
  composer: ReturnType<typeof useNoteDraft>;
  notes: CanvasNote[];
  people: Person[];
  me: Person;
  owner: boolean;
  canPrompt: boolean;
  busy: boolean;
  send: (note: CanvasNote) => void;
  remove?: (note: CanvasNote) => void;
}) {
  const { text: draft, edit: setDraft, saving, error } = composer;
  const [mention, setMention] = useState<{ start: number; query: string }>();
  const [active, setActive] = useState(0);
  const field = useRef<HTMLTextAreaElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const caret = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    const at = caret.current;
    if (at === undefined || !field.current) return;
    caret.current = undefined;
    field.current.focus();
    field.current.setSelectionRange(at, at);
  }, [draft]);
  useEffect(() => {
    const scroll = list.current;
    if (scroll) scroll.scrollTop = scroll.scrollHeight;
  }, [notes.length]);
  const matches = useMemo(() => {
    if (!mention) return [];
    const query = mention.query.toLocaleLowerCase();
    return people
      .filter((p) => p.userId !== me.userId)
      .filter((p) => p.name.toLocaleLowerCase().startsWith(query))
      .slice(0, 6);
  }, [mention, people, me.userId]);
  if (!shared)
    return (
      <div className="canvas-notes-empty">
        <strong>Share this canvas to leave notes</strong>
        <p>Notes are for the people in a shared canvas.</p>
      </div>
    );
  function track(value: string, caret: number) {
    const before = value.slice(0, caret);
    const at = /(^|\s)@([^\s@]*)$/.exec(before);
    setMention(
      at ? { start: caret - at[2].length - 1, query: at[2] } : undefined,
    );
    setActive(0);
  }
  function pick(person: Person) {
    if (!mention) return;
    const first = person.name.trim().split(/\s+/)[0];
    const end = mention.start + 1 + mention.query.length;
    const next =
      draft.slice(0, mention.start) + "@" + first + " " + draft.slice(end);
    setDraft(next);
    setMention(undefined);
    caret.current = mention.start + first.length + 2;
  }
  const canAdd = !busy && composer.canAdd;
  const addLabel = saving ? "Adding…" : "Add note";
  function add() {
    if (!canAdd) return;
    setMention(undefined);
    void composer.add();
  }
  return (
    <>
      <ol className="canvas-notes" ref={list} aria-label="Notes">
        {!notes.length && (
          <li className="canvas-notes-empty">
            <strong>No notes yet</strong>
            <p>
              Leave a note for your team. Anyone who can prompt can send it to
              the agent.
            </p>
          </li>
        )}
        {notes.map((note) => {
          const mine = note.authorId === me.userId;
          const actions =
            remove && (mine || owner)
              ? [
                  {
                    id: "delete",
                    label: "Delete note",
                    icon: Trash2Icon,
                    danger: true,
                    onSelect: () => remove?.(note),
                  },
                ]
              : [];
          return (
            <li
              key={note.id}
              className="canvas-note"
              data-mine={mine || undefined}
            >
              <div className="live-author canvas-note-author">
                <Sender name={note.authorName} memberId={note.authorId} />
                <span aria-hidden="true">{note.authorName}</span>
                {note.at !== undefined && (
                  <time dateTime={new Date(note.at).toISOString()}>
                    {time(note.at)}
                  </time>
                )}
              </div>
              <p className="canvas-note-text">
                <NoteText text={note.text} people={people} />
              </p>
              {note.sentBy && (
                <span className="canvas-note-sent">
                  <CheckIcon size={12} aria-hidden="true" />
                  Sent as prompt by {note.sentBy}
                </span>
              )}
              {(canPrompt || actions.length > 0) && (
                <div className="canvas-note-actions">
                  {canPrompt && (
                    <Button
                      size="sm"
                      variant="tertiary"
                      disabled={busy}
                      onClick={() => send(note)}
                    >
                      Send as prompt
                    </Button>
                  )}
                  {actions.length > 0 && (
                    <ItemMenuButton label="Note actions" actions={actions} />
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ol>
      {error && (
        <p className="live-notice" role="alert">
          Couldn’t confirm the save. {error}
        </p>
      )}
      <div className="canvas-note-dock session-dock">
        <form
          className="canvas-note-compose session-editor"
          onSubmit={(event) => {
            event.preventDefault();
            add();
          }}
        >
          {mention && matches.length > 0 && (
            <div
              className="canvas-mention-menu"
              role="listbox"
              aria-label="People"
            >
              {matches.map((person, i) => (
                <div
                  key={person.userId}
                  role="option"
                  tabIndex={-1}
                  aria-selected={i === active}
                  onMouseDown={(event) => {
                    event.preventDefault();
                    pick(person);
                  }}
                  onMouseEnter={() => setActive(i)}
                >
                  <span className="canvas-note-avatar" aria-hidden="true">
                    {memberInitials(person.name)}
                  </span>
                  {person.name}
                </div>
              ))}
            </div>
          )}
          <textarea
            ref={field}
            aria-label="Note"
            placeholder="Leave a note for your team"
            value={draft}
            readOnly={saving}
            rows={2}
            maxLength={2000}
            onChange={(event) => {
              setDraft(event.target.value);
              track(event.target.value, event.target.selectionStart);
            }}
            onKeyDown={(event) => {
              if (mention && matches.length) {
                if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                  event.preventDefault();
                  const step = event.key === "ArrowDown" ? 1 : -1;
                  setActive(
                    (n) => (n + step + matches.length) % matches.length,
                  );
                  return;
                }
                if (event.key === "Enter" || event.key === "Tab") {
                  event.preventDefault();
                  pick(matches[active]);
                  return;
                }
                if (event.key === "Escape") {
                  event.preventDefault();
                  setMention(undefined);
                  return;
                }
              }
              if (
                event.key === "Enter" &&
                !event.shiftKey &&
                !event.nativeEvent.isComposing
              ) {
                event.preventDefault();
                add();
              }
            }}
          />
          <div className="session-buttons">
            <Button
              className="th-button--icon session-send"
              variant="primary"
              size="sm"
              type="submit"
              title={addLabel}
              aria-label={addLabel}
              disabled={!canAdd}
            >
              {saving ? (
                <LoaderCircle
                  className="session-spin"
                  size={16}
                  aria-hidden="true"
                />
              ) : (
                <ArrowUp size={20} aria-hidden="true" />
              )}
            </Button>
          </div>
        </form>
      </div>
    </>
  );
}

export function CanvasPanel({
  tab,
  select,
  close,
  notes,
  sources,
}: {
  tab: "notes" | "sources";
  select: (tab: "notes" | "sources") => void;
  close: () => void;
  notes: React.ReactNode;
  sources: React.ReactNode;
}) {
  return (
    <aside
      className="canvas-panel"
      aria-label={tab === "notes" ? "Notes" : "Sources"}
    >
      <div className="canvas-panel-head">
        <div role="tablist" aria-label="Canvas panel">
          {(["notes", "sources"] as const).map((name) => (
            <Button
              key={name}
              variant="tertiary"
              size="sm"
              role="tab"
              aria-selected={tab === name}
              onClick={() => select(name)}
            >
              {name === "notes" ? "Notes" : "Sources"}
            </Button>
          ))}
        </div>
        <IconButton
          icon={XIcon}
          size="sm"
          variant="tertiary"
          aria-label="Close panel"
          title="Close panel"
          onClick={close}
        />
      </div>
      <div className="canvas-panel-body" role="tabpanel">
        {tab === "notes" ? notes : sources}
      </div>
    </aside>
  );
}
