import {
  useLayoutEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { Button } from "../../ui/button.js";
import { Box, FileText, Plug, Search } from "lucide-react";

type Integration = { name: string; description?: string };
export type LiveCatalog = {
  skills: Integration[];
  connectors: Integration[];
  files: string[];
};

type Reference = Integration & {
  kind: keyof LiveCatalog;
  // An MCP server row in the insert menu, standing in for all its tools.
  server?: boolean;
  label: string;
  token: string;
  search: string;
};
const icons = { files: FileText, skills: Box, connectors: Plug };

function reference(
  kind: Reference["kind"],
  item: Integration,
  skillPrefix: string,
) {
  const { name, description } = item;
  const prefix =
    kind === "skills"
      ? skillPrefix
      : kind === "connectors"
        ? "Use MCP tool "
        : "@";
  const label =
    kind === "skills"
      ? name.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())
      : name;
  return {
    ...item,
    kind,
    label,
    token: prefix + name,
    search: [name, label, description].join(" ").toLowerCase(),
  };
}

export function useReferences(
  catalog: LiveCatalog | undefined,
  files: string[],
  skills: string[] | undefined,
  connectors: string[] | undefined,
  skillPrefix: string,
) {
  return useMemo(() => {
    const plain = (name: string) => ({ name });
    const tools = catalog?.connectors ?? connectors?.map(plain) ?? [];
    const servers = new Set(tools.map(({ name }) => name.split("/", 1)[0]));
    return [
      ...(catalog?.skills ?? skills?.map(plain) ?? []).map((item) =>
        reference("skills", item, skillPrefix),
      ),
      ...tools.map((item) => reference("connectors", item, skillPrefix)),
      ...Array.from(servers, (name) => ({
        ...reference("connectors", { name }, skillPrefix),
        token: "Use MCP server " + name,
        server: true,
      })),
      ...Array.from(new Set([...(catalog?.files ?? []), ...files]), (name) =>
        reference("files", { name }, skillPrefix),
      ),
    ];
  }, [catalog, files, skills, connectors, skillPrefix]);
}

export function promptText(text: string, entries: Reference[]) {
  const first = text.match(/^\s*(\/\S+)/)?.[1];
  if (
    !first ||
    !entries.some((item) => item.kind === "skills" && item.token === first)
  )
    return text;
  return "Use skill " + text.trimStart();
}

function matches(
  entries: Reference[],
  query: string,
  kind?: keyof LiveCatalog | "actions",
  limit = 50,
) {
  const term = query.trim().toLowerCase();
  const direct = [];
  const other = [];
  for (const item of entries) {
    if (kind && kind !== "files" && item.kind === "files") break;
    if (kind && kind !== "actions" && item.kind !== kind) continue;
    // The MCP picker lists servers; typed suggestions list individual tools.
    if (!!item.server !== (kind === "connectors")) continue;
    if (item.search.startsWith(term)) direct.push(item);
    else if (other.length < limit && item.search.includes(term))
      other.push(item);
    if (direct.length === limit) break;
  }
  return [...direct, ...other].slice(0, limit);
}

function ReferenceLabel({ item }: { item: Reference }) {
  const Icon = icons[item.kind];
  return (
    <>
      <Icon size={16} aria-hidden />
      <span className="session-reference-name">{item.label}</span>
      {item.description && (
        <span className="session-reference-detail">{item.description}</span>
      )}
    </>
  );
}

type Destination = {
  field: RefObject<HTMLTextAreaElement | null>;
  write: (text: string) => void;
};

export function insertReference(
  { field, write }: Destination,
  token: string,
  start?: number,
) {
  const input = field.current;
  if (!input || input.readOnly) return;
  const from = start ?? input.selectionStart;
  const end = input.selectionEnd;
  const prefix = /\S$/.test(input.value.slice(0, from)) ? " " : "";
  const space = input.value[end] === " ";
  input.focus();
  input.setRangeText(prefix + token + " ", from, end + Number(space), "end");
  write(input.value);
}

function indexTokens(entries: Reference[]) {
  const index = new Map<string, Reference[]>();
  for (const item of entries) {
    const first = item.token.split(/\s/, 1)[0];
    const bucket = index.get(first);
    if (bucket) bucket.push(item);
    else index.set(first, [item]);
  }
  for (const bucket of index.values()) {
    if (bucket.length > 1)
      bucket.sort((a, b) => b.token.length - a.token.length);
  }
  return index;
}

function lookup(text: string, index: Map<string, Reference[]>) {
  const tokens = [];
  let last = 0;
  for (const match of text.matchAll(/(?:^|\s)([@$/]\S+|Use MCP (?:tool|server) \S+)/g)) {
    const start = match.index + match[0].length - match[1].length;
    if (start < last) continue;
    const first = match[1].split(/\s/, 1)[0];
    const candidates =
      index.get(first) ?? index.get(first.replace(/[.,;:!?]+$/, ""));
    const item = candidates?.find(
      ({ token }) =>
        text.startsWith(token, start) &&
        /[\s.,;:!?]/.test(text[start + token.length] ?? " "),
    );
    if (!item) continue;
    const end = start + item.token.length;
    tokens.push({ item, start, end, before: text.slice(last, start) });
    last = end;
  }
  return tokens;
}

function InlineToken({ item }: { item: Reference }) {
  const Icon = icons[item.kind];
  if (item.kind === "skills")
    return (
      <span className="session-token session-skill">
        {item.token}
        <span className="session-skill-label">
          <Icon size={14} />
          {item.label}
        </span>
      </span>
    );
  const prefix = item.kind === "connectors" ? 3 : 1;
  return (
    <span className="session-token">
      <span>
        {item.token.slice(0, prefix)}
        <Icon size={13} />
      </span>
      {item.token.slice(prefix)}
    </span>
  );
}

function fitSkills(preview: HTMLElement) {
  const labels = Array.from(
    preview.querySelectorAll<HTMLElement>(".session-skill-label"),
  );
  const sizes = labels.map((label) => {
    const lines = label.parentElement?.getClientRects();
    return lines?.length === 1 ? lines[0].width / label.offsetWidth : 0;
  });
  labels.forEach((label, i) => {
    label.style.transform = "scaleX(" + Math.min(1, sizes[i]) + ")";
    label.parentElement?.toggleAttribute("data-fitted", sizes[i] >= 0.7);
  });
}

function useSuggestions(items: Reference[], pick: (item: Reference) => void) {
  const id = useId();
  const list = useRef<HTMLDivElement>(null);
  const [choice, select] = useState(0);
  const selected = Math.min(choice, items.length - 1);

  function reset() {
    select(0);
    if (list.current) list.current.scrollTop = 0;
  }

  function navigate(e: KeyboardEvent) {
    if (
      selected < 0 ||
      e.shiftKey ||
      e.metaKey ||
      e.altKey ||
      e.ctrlKey ||
      e.nativeEvent.isComposing
    )
      return false;
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      const next =
        (selected + (e.key === "ArrowDown" ? 1 : -1) + items.length) %
        items.length;
      select(next);
      list.current?.children[next]?.scrollIntoView({ block: "nearest" });
      return true;
    }
    if (e.key === "Enter" || e.key === "Tab") {
      e.preventDefault();
      if (!e.repeat) pick(items[selected]);
      return true;
    }
    return false;
  }

  return {
    reset,
    navigate,
    attributes: {
      "aria-autocomplete": "list" as const,
      "aria-controls": selected >= 0 ? id : undefined,
      "aria-activedescendant": selected >= 0 ? id + "-" + selected : undefined,
    },
    listbox: selected >= 0 && (
      <div
        ref={list}
        className="session-options"
        id={id}
        role="listbox"
        aria-label="Project suggestions"
      >
        {items.map((item, i) => (
          <Button
            size="sm"
            variant="tertiary"
            key={item.token}
            role="option"
            type="button"
            tabIndex={-1}
            id={id + "-" + i}
            aria-selected={i === selected}
            onMouseDown={(event) => event.preventDefault()}
            onMouseMove={() => select(i)}
            onClick={() => pick(item)}
            title={
              item.description
                ? item.name + " · " + item.description
                : item.name
            }
          >
            <ReferenceLabel item={item} />
          </Button>
        ))}
      </div>
    ),
  };
}

export function ReferencePicker({
  entries,
  kind,
  pick,
}: {
  entries: Reference[];
  kind: keyof LiveCatalog;
  pick: (item: Reference) => void;
}) {
  const [query, search] = useState("");
  const [limit, setLimit] = useState(100);
  const input = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const thumb = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => input.current?.focus(), []);
  const files = kind === "files";
  const name = files
    ? "project files"
    : kind === "skills"
      ? "skills"
      : "MCPs";
  const filtered = matches(entries, query, kind, limit + 1);
  const items = filtered.slice(0, limit);
  const suggestions = useSuggestions(files ? [] : items, pick);
  // The scrollbar floats over the rows, so a row's highlight runs edge to edge.
  // More rows load as the list nears its end.
  function scrolled() {
    const list = box.current?.querySelector<HTMLElement>(".session-options");
    const bar = thumb.current;
    if (!list || !bar) return;
    const { scrollTop, scrollHeight, clientHeight } = list;
    if (scrollHeight - scrollTop - clientHeight < 120 && filtered.length > limit)
      setLimit(limit + 100);
    const overflow = scrollHeight > clientHeight + 1;
    bar.hidden = !overflow;
    if (!overflow) return;
    const size = Math.max(24, (clientHeight / scrollHeight) * clientHeight);
    const top = (scrollTop / (scrollHeight - clientHeight)) * (clientHeight - size);
    bar.style.height = `${size}px`;
    bar.style.transform = `translateY(${list.offsetTop + top}px)`;
  }
  useLayoutEffect(scrolled);
  return (
    <>
      <div
        className="session-reference-search"
        onMouseDown={(e) => {
          if (e.target !== input.current) {
            e.preventDefault();
            input.current?.focus();
          }
        }}
      >
        <Search size={16} aria-hidden />
        <input
          type="search"
          ref={input}
          placeholder={"Find " + name}
          aria-label={"Find " + name}
          {...(!files && suggestions.attributes)}
          value={query}
          onChange={(e) => {
            search(e.target.value);
            setLimit(100);
            suggestions.reset();
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (!suggestions.navigate(e) && e.key === "Enter") {
              e.preventDefault();
            }
          }}
        />
      </div>
      <div
        ref={box}
        className="session-reference-list"
        onScrollCapture={scrolled}
      >
        {files ? (
          <div className="session-options">
            {items.map((item) => (
              <Button
                size="sm"
                variant="tertiary"
                key={item.token}
                type="button"
                title={item.name}
                onClick={() => pick(item)}
              >
                <ReferenceLabel item={item} />
              </Button>
            ))}
          </div>
        ) : (
          suggestions.listbox
        )}
        <span ref={thumb} className="session-reference-thumb" hidden aria-hidden />
      </div>
      {!filtered.length && (
        <small role="status">
          {query
            ? "No matches."
            : files
              ? "No project files available."
              : "No available " + name + " in this session."}
        </small>
      )}
    </>
  );
}

type FieldProps = Destination &
  Omit<ComponentProps<"textarea">, "value" | "ref"> & {
    entries: Reference[];
    value: string;
  };
export function PromptField({
  field,
  write,
  value,
  entries,
  onKeyDown,
  ...props
}: FieldProps) {
  const preview = useRef<HTMLDivElement>(null);
  const [trigger, setTrigger] = useState<{
    text: string;
    start: number;
    term: string;
    marker: string;
  }>();
  const active =
    !props.readOnly && trigger?.text === value ? trigger : undefined;
  const suggestions = active
    ? matches(
        entries,
        active.term,
        active.marker === "@"
          ? undefined
          : active.marker === "/"
            ? "actions"
            : "skills",
      )
    : [];
  const results = useSuggestions(suggestions, pick);
  const index = useMemo(() => indexTokens(entries), [entries]);
  const tokens = useMemo(() => lookup(value, index), [value, index]);
  const decorated = tokens.length > 0;
  useLayoutEffect(() => {
    const view = preview.current;
    if (!view || !field.current) return;
    view.scrollTop = field.current.scrollTop;
    fitSkills(view);
  }, [field, tokens]);
  useLayoutEffect(() => {
    const view = preview.current;
    if (!view || !decorated) return;
    const observer = new ResizeObserver(() => fitSkills(view));
    observer.observe(view);
    return () => observer.disconnect();
  }, [decorated]);

  function pick(item: Reference) {
    if (!active) return;
    insertReference({ field, write }, item.token, active.start);
    setTrigger(undefined);
  }

  return (
    <>
      <div className="session-input" data-decorated={decorated}>
        {decorated && (
          <div className="session-preview" aria-hidden ref={preview}>
            {tokens.map(({ item, start, before }) => (
              <span key={start}>
                {before}
                <InlineToken item={item} />
              </span>
            ))}
            {value.slice(tokens[tokens.length - 1].end)}
          </div>
        )}
        <textarea
          {...props}
          ref={field}
          value={value}
          {...results.attributes}
          onScroll={(e) => {
            if (preview.current)
              preview.current.scrollTop = e.currentTarget.scrollTop;
          }}
          onClick={() => setTrigger(undefined)}
          onBlur={() => setTrigger(undefined)}
          onChange={(e) => {
            const { value: text, selectionStart: caret } = e.currentTarget;
            write(text);
            const match = text
              .slice(0, caret)
              .match(/(?:^|\s)([@/$])([^\s@]*)$/);
            setTrigger(
              match
                ? {
                    text,
                    start: caret - match[2].length - 1,
                    marker: match[1],
                    term: match[2],
                  }
                : undefined,
            );
            results.reset();
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            const plain = !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey;
            if (active && e.key === "Escape") {
              e.preventDefault();
              setTrigger(undefined);
              return;
            }
            if (results.navigate(e)) return;
            const input = e.currentTarget;
            if (
              plain &&
              !input.readOnly &&
              input.selectionStart === input.selectionEnd &&
              (e.key === "Backspace" || e.key === "Delete")
            ) {
              const caret = input.selectionStart;
              const token = tokens.find(({ start, end }) =>
                e.key === "Backspace"
                  ? caret === end || (caret === end + 1 && value[end] === " ")
                  : caret === start,
              );
              if (token) {
                e.preventDefault();
                const end = token.end + (value[token.end] === " " ? 1 : 0);
                input.setRangeText("", token.start, end, "start");
                write(input.value);
                setTrigger(undefined);
                return;
              }
            }
            if (
              [
                "Home",
                "End",
                "ArrowLeft",
                "ArrowRight",
                "Enter",
                "Tab",
              ].includes(e.key)
            )
              setTrigger(undefined);
            onKeyDown?.(e);
          }}
        />
      </div>
      {results.listbox && (
        <div className="session-pop" data-menu="mentions">
          {results.listbox}
        </div>
      )}
    </>
  );
}
