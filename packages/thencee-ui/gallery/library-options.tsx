// Four ways to merge Memories, Skills, Sessions and Plans into one Library. Each option is a full app frame built
// from package classes only, with working type switch, search and row click. scripts/check-proof.ts measures the frames.
import "./layout.css";
import "./library-options.css";
import {
  ArrowLeft,
  ChevronsUpDown,
  CirclePlus,
  Clock,
  File,
  FolderGit2,
  House,
  Inbox,
  Layers,
  Library as LibraryIcon,
  ListChecks,
  ListFilter,
  MessagesSquare,
  Plus,
  Radio,
  RefreshCw,
  ScrollText,
  Search,
  Settings,
  UserPlus,
  type LucideIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import {
  Avatar,
  people,
  StatusBadge,
  type Person,
  type Status,
} from "./memory-content.js";
import { addSection } from "./sections.js";

type Kind = "memory" | "skill" | "session" | "plan";
type View = Kind | "all";
type Column = "type" | "agent" | "repository" | "person" | "updated" | "status";

type Item = {
  id: string;
  kind: Kind;
  title: string;
  repository: string;
  person: Person;
  /** Minutes since the last update, so every option sorts the same rows the same way. */
  age: number;
  agent?: "Claude Code" | "Codex";
  status?: Status;
};

const order: readonly Kind[] = ["memory", "skill", "session", "plan"];

/** Today's four lists, from apps/mac/src/components/library/index-pages.ts, with person labels from copy-cuts.md. */
const kinds: Record<
  Kind,
  {
    label: string;
    one: string;
    icon: LucideIcon;
    columns: Column[];
    person: string;
    byName?: true;
  }
> = {
  memory: {
    label: "Memories",
    one: "Memory",
    icon: Layers,
    columns: ["agent", "repository", "person", "updated", "status"],
    person: "Updated by",
  },
  skill: {
    label: "Skills",
    one: "Skill",
    icon: File,
    columns: ["repository", "person", "status"],
    person: "Created by",
    byName: true,
  },
  session: {
    label: "Sessions",
    one: "Session",
    icon: MessagesSquare,
    columns: ["agent", "repository", "person", "updated", "status"],
    person: "Created by",
  },
  plan: {
    label: "Plans",
    one: "Plan",
    icon: ScrollText,
    columns: ["repository", "person", "updated", "status"],
    person: "Created by",
  },
};

/** Every list status, in the words copy-cuts.md keeps. */
const statuses = {
  conflict: { label: "Conflict", tone: "danger" },
  failed: { label: "Upload failed", tone: "danger" },
  unreadable: { label: "Couldn’t read", tone: "danger" },
  blocked: { label: "Upload blocked", tone: "warning" },
  review: { label: "Needs review", tone: "warning" },
  approval: { label: "Waiting for approval", tone: "warning" },
  update: { label: "Update available", tone: "info" },
  waiting: { label: "Waiting to sync" },
  edits: { label: "Local edits" },
  mac: { label: "On this Mac" },
} satisfies Record<string, Status>;

const { maya, ravi, dana, you } = people;
const desktop = "thencee-desktop";
const api = "thencee-api";
const dashboard = "thencee-dashboard";
const hour = 60;
const day = 24 * hour;

const rows: [Kind, string, string, Person, number, Item["agent"]?, Status?][] =
  [
    ["memory", "AGENTS.md", desktop, you, 40, "Claude Code", statuses.review],
    ["memory", "CLAUDE.md", desktop, maya, 2 * hour, "Claude Code"],
    [
      "memory",
      "Release checklist for desktop builds",
      desktop,
      maya,
      5 * hour,
      "Codex",
      statuses.edits,
    ],
    [
      "memory",
      "Why the sync queue retries uploads after the Mac wakes from sleep, and what Thencee shows while it waits for the network",
      api,
      ravi,
      day,
      "Claude Code",
      statuses.conflict,
    ],
    [
      "memory",
      "Keychain prompts on first launch",
      desktop,
      dana,
      2 * day,
      "Codex",
    ],
    [
      "memory",
      "Naming rules for shared skills",
      api,
      you,
      3 * day,
      "Claude Code",
      statuses.waiting,
    ],
    [
      "memory",
      "MEMORY.md",
      dashboard,
      ravi,
      7 * day,
      "Claude Code",
      statuses.unreadable,
    ],
    [
      "memory",
      "Offline edits and conflict copies",
      api,
      maya,
      9 * day,
      "Codex",
    ],
    ["skill", "accessibility-audit", desktop, maya, 6 * hour],
    ["skill", "changelog", api, you, 2 * day, undefined, statuses.edits],
    [
      "skill",
      "code-review",
      desktop,
      you,
      3 * hour,
      undefined,
      statuses.update,
    ],
    [
      "skill",
      "dependency-upgrade",
      desktop,
      maya,
      4 * day,
      undefined,
      statuses.review,
    ],
    ["skill", "figma-handoff", dashboard, dana, 5 * day],
    [
      "skill",
      "flaky-test-triage-for-sharded-playwright-runs-on-webkit-and-chromium",
      desktop,
      maya,
      day,
      undefined,
      statuses.blocked,
    ],
    ["skill", "incident-summary", api, ravi, 8 * day],
    [
      "skill",
      "release-notes-voice",
      api,
      ravi,
      2 * hour,
      undefined,
      statuses.approval,
    ],
    [
      "session",
      "Fix packaged launcher identity on first run",
      desktop,
      maya,
      12,
      "Codex",
    ],
    [
      "session",
      "Skills index redesign review",
      desktop,
      you,
      hour,
      "Claude Code",
      statuses.edits,
    ],
    [
      "session",
      "Restore local catalogs before the first sync after reinstalling on a second Mac with a different account",
      api,
      ravi,
      3 * hour,
      "Codex",
      statuses.conflict,
    ],
    [
      "session",
      "Investigate sync retry after sleep",
      api,
      you,
      5 * hour,
      "Codex",
      statuses.failed,
    ],
    [
      "session",
      "Governance spec flake on CI",
      api,
      dana,
      2 * day,
      "Claude Code",
      statuses.waiting,
    ],
    [
      "session",
      "Token audit for the Skills table",
      desktop,
      you,
      4 * day,
      "Claude Code",
      statuses.mac,
    ],
    [
      "session",
      "Onboarding folder step illustration",
      dashboard,
      dana,
      6 * day,
      "Claude Code",
    ],
    [
      "session",
      "Capture detail states for memories",
      api,
      maya,
      8 * day,
      "Codex",
    ],
    [
      "plan",
      "Library navigation merge",
      desktop,
      you,
      20,
      undefined,
      statuses.edits,
    ],
    [
      "plan",
      "Rename Live to Canvas",
      desktop,
      maya,
      3 * hour,
      undefined,
      statuses.review,
    ],
    ["plan", "Sync budget for large projects", api, ravi, day],
    [
      "plan",
      "Desktop 0.3.54 release",
      desktop,
      maya,
      2 * day,
      undefined,
      statuses.waiting,
    ],
    [
      "plan",
      "Replace the Tailwind utilities in every settings panel with package classes and tokens",
      desktop,
      dana,
      5 * day,
      undefined,
      statuses.blocked,
    ],
    ["plan", "Archive and restore projects", api, you, 10 * day],
  ];

const items: readonly Item[] = rows.map(
  ([kind, title, repository, person, age, agent, status], index) => ({
    id: `${kind}-${index}`,
    kind,
    title,
    repository,
    person,
    age,
    agent,
    status,
  }),
);

const ago = (minutes: number) =>
  minutes < hour
    ? `${minutes}m ago`
    : minutes < day
      ? `${Math.floor(minutes / hour)}h ago`
      : minutes < 7 * day
        ? `${Math.floor(minutes / day)}d ago`
        : `Dec ${19 - Math.floor(minutes / day)}`;

const columns: Record<
  Column,
  {
    label: string;
    width: "sm" | "md" | "lg" | "xl";
    muted?: true;
    cell: (item: Item) => ReactNode;
  }
> = {
  type: { label: "Type", width: "sm", cell: (item) => kinds[item.kind].one },
  agent: {
    label: "Agent",
    width: "md",
    muted: true,
    cell: (item) => item.agent,
  },
  repository: {
    label: "Repository",
    width: "lg",
    muted: true,
    cell: (item) => item.repository,
  },
  person: {
    label: "",
    width: "md",
    cell: ({ person }) => (
      <span className="th-row">
        <Avatar person={person} />
        {person.name}
      </span>
    ),
  },
  updated: {
    label: "Updated",
    width: "sm",
    muted: true,
    cell: (item) => ago(item.age),
  },
  status: {
    label: "Status",
    width: "xl",
    cell: (item) => item.status && <StatusBadge status={item.status} />,
  },
};

const allColumns: Column[] = [
  "type",
  "repository",
  "person",
  "updated",
  "status",
];

function matches(view: View, query: string) {
  const text = query.trim().toLocaleLowerCase();
  const found = items.filter(
    (item) =>
      (view === "all" || item.kind === view) &&
      item.title.toLocaleLowerCase().includes(text),
  );
  return view !== "all" && kinds[view].byName
    ? found.sort((a, b) => a.title.localeCompare(b.title))
    : found.sort((a, b) => a.age - b.age);
}

const count = (view: View, query = "") => matches(view, query).length;

function useLibrary<T extends View>(initial: T) {
  const [view, setView] = useState<T>(initial);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<Item | null>(null);
  return { view, setView, query, setQuery, open, setOpen };
}

/** What the table, search and empty state need from any option's state. */
type Library = {
  view: View;
  query: string;
  setQuery: (query: string) => void;
  setOpen: (item: Item | null) => void;
};

function Table({
  shown,
  person,
  list,
  onOpen,
}: {
  shown: Column[];
  person: string;
  list: readonly Item[];
  onOpen: (item: Item) => void;
}) {
  return (
    <table className="th-table">
      <colgroup>
        <col />
        {shown.map((column) => (
          <col
            key={column}
            className={`th-table__col--${columns[column].width}`}
          />
        ))}
      </colgroup>
      <thead>
        <tr>
          <th className="th-table__head" scope="col">
            Name
          </th>
          {shown.map((column) => (
            <th key={column} className="th-table__head" scope="col">
              {column === "person" ? person : columns[column].label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {list.map((item, index) => (
          <tr
            key={item.id}
            className="th-table__row"
            tabIndex={0}
            onClick={() => onOpen(item)}
            onKeyDown={(event) => event.key === "Enter" && onOpen(item)}
            {...(index === 0 ? { "data-proof-open": "" } : {})}
          >
            <td className="th-table__cell" title={item.title}>
              {item.title}
            </td>
            {shown.map((column) => (
              <td
                key={column}
                className={`th-table__cell${columns[column].muted ? " th-table__cell--muted" : ""}`}
              >
                {columns[column].cell(item)}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** The table for one view, or the empty state when search finds nothing. */
function Results({
  library,
  shown,
  person,
}: {
  library: Library;
  shown: Column[];
  person: string;
}) {
  const list = matches(library.view, library.query);
  if (list.length)
    return (
      <Table
        shown={shown}
        person={person}
        list={list}
        onOpen={library.setOpen}
      />
    );
  const noun =
    library.view === "all"
      ? "items"
      : kinds[library.view].label.toLocaleLowerCase();
  return (
    <div className="th-empty">
      <Search />
      <h3 className="th-empty__title">No matching {noun}</h3>
      <button
        type="button"
        className="th-button"
        onClick={() => library.setQuery("")}
      >
        <span className="th-button__content">Clear search</span>
      </button>
    </div>
  );
}

function KindSwitch({
  value,
  options,
  onChange,
}: {
  value: View;
  options: readonly { value: View; label: string; count: number }[];
  onChange: (value: View) => void;
}) {
  return (
    <div className="th-segmented" role="radiogroup" aria-label="Type">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          className="th-segmented__item"
          aria-checked={option.value === value}
          data-proof-switch=""
          onClick={() => onChange(option.value)}
        >
          {option.label}
          <span className="th-segmented__count">{option.count}</span>
        </button>
      ))}
    </div>
  );
}

function SearchField({
  library,
  placeholder,
}: {
  library: Library;
  placeholder: string;
}) {
  return (
    <label className="th-input th-toolbar__search">
      <Search />
      <input
        className="th-input__control"
        type="search"
        placeholder={placeholder}
        aria-label={placeholder}
        value={library.query}
        onChange={(event) => library.setQuery(event.target.value)}
      />
    </label>
  );
}

const filterSort = (
  <button
    type="button"
    className="th-button th-button--ghost th-button--icon"
    aria-label="Filter and sort"
    title="Filter and sort"
  >
    <ListFilter />
  </button>
);

/** The one action that differs by type: Skills adds from your global skills, the other lists rescan this Mac. */
function Action({ view }: { view: View }) {
  return view === "skill" ? (
    <button type="button" className="th-button">
      <span className="th-button__content">
        <Plus />
        Add skills
      </span>
    </button>
  ) : (
    <button
      type="button"
      className="th-button th-button--ghost th-button--icon"
      aria-label="Refresh"
      title="Refresh"
    >
      <RefreshCw />
    </button>
  );
}

function NavItem({
  icon: Icon,
  label,
  current,
  trailing,
  onClick,
  proofSwitch,
}: {
  icon: LucideIcon;
  label: string;
  current?: boolean;
  trailing?: ReactNode;
  onClick?: () => void;
  /** Marks the item for check-proof.ts, which clicks each switch and measures the frame again. */
  proofSwitch?: boolean;
}) {
  return (
    <button
      type="button"
      className="th-sidebar__item"
      aria-current={current ? "page" : undefined}
      onClick={onClick}
      {...(proofSwitch ? { "data-proof-switch": "" } : {})}
    >
      <Icon />
      <span className="th-sidebar__label">{label}</span>
      {trailing}
    </button>
  );
}

type SidebarLayout = "today" | "merged" | "grouped";

function Sidebar({
  layout,
  current,
  onKind,
}: {
  layout: SidebarLayout;
  current?: Kind;
  onKind?: (kind: Kind) => void;
}) {
  const library = (kind: Kind) => (
    <NavItem
      key={kind}
      icon={kinds[kind].icon}
      label={kinds[kind].label}
      current={current === kind}
      trailing={<span className="th-sidebar__count">{count(kind)}</span>}
      onClick={onKind && (() => onKind(kind))}
      proofSwitch={Boolean(onKind)}
    />
  );
  const canvas = <NavItem icon={Radio} label="Canvas" />;
  const reviews = (
    <NavItem
      icon={ListChecks}
      label="Reviews"
      trailing={<span className="th-sidebar__count">2</span>}
    />
  );
  return (
    <nav className="th-sidebar" aria-label="Thencee">
      <div className="th-sidebar__section">
        <NavItem icon={House} label="Home" />
        <NavItem
          icon={Inbox}
          label="Inbox"
          trailing={
            <span
              className="th-badge th-badge--unread th-badge--dot"
              aria-label="Unread"
            />
          }
        />
        {layout === "today" && (
          <>
            {library("memory")}
            {library("skill")}
            {canvas}
            {library("session")}
            {library("plan")}
            {reviews}
          </>
        )}
        {layout === "merged" && (
          <>
            <NavItem
              icon={LibraryIcon}
              label="Library"
              current={current !== undefined}
            />
            {canvas}
            {reviews}
          </>
        )}
        {layout === "grouped" && (
          <>
            {canvas}
            {reviews}
          </>
        )}
      </div>
      {layout === "grouped" && (
        <div className="th-sidebar__section">
          <div className="th-sidebar__heading">Library</div>
          {order.map(library)}
        </div>
      )}
      <div className="th-sidebar__footer">
        <NavItem icon={Settings} label="Settings" />
        <NavItem icon={UserPlus} label="Join project" />
        <NavItem icon={CirclePlus} label="Add project" />
        <NavItem
          icon={FolderGit2}
          label="Thencee desktop"
          trailing={<ChevronsUpDown />}
        />
      </div>
    </nav>
  );
}

function Shell({
  sidebar,
  children,
}: {
  sidebar: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="th-app">
      <div className="th-app__sidebar">{sidebar}</div>
      <div className="th-app__content">{children}</div>
    </div>
  );
}

function Page({
  header,
  children,
}: {
  header: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="th-page">
      <div className="th-page__header">{header}</div>
      <div className="th-page__banner" />
      <div className="th-page__body">{children}</div>
    </div>
  );
}

/** Where a row click leads: the item's page, with a back button that returns to the list as it was. */
function Detail({
  item,
  back,
  onBack,
}: {
  item: Item;
  back: string;
  onBack: () => void;
}) {
  return (
    <Page
      header={
        <div className="th-toolbar">
          <button
            type="button"
            className="th-button th-button--ghost th-button--sm"
            data-proof-back=""
            onClick={onBack}
          >
            <span className="th-button__content">
              <ArrowLeft />
              {back}
            </span>
          </button>
        </div>
      }
    >
      <article className="th-reading">
        <div className="th-stack th-stack--gap-2">
          <header className="th-page-header">
            <div className="th-page-header__text">
              <h2 className="th-page-header__title" title={item.title}>
                {item.title}
              </h2>
              <p className="th-page-header__meta">
                {kinds[item.kind].one} in {item.repository}
              </p>
            </div>
            {item.status && (
              <div className="th-page-header__actions">
                <StatusBadge status={item.status} />
              </div>
            )}
          </header>
          <div className="th-facts">
            <span className="th-facts__item">
              <Avatar person={item.person} />
              <span className="th-facts__text">{item.person.name}</span>
            </span>
            <span className="th-facts__item">
              <Clock aria-hidden="true" />
              <span className="th-facts__text">Updated {ago(item.age)}</span>
            </span>
          </div>
        </div>
      </article>
    </Page>
  );
}

const typeOptions = (query = "") =>
  order.map((kind) => ({
    value: kind,
    label: kinds[kind].label,
    count: count(kind, query),
  }));

/** A. Tabs inside Library: the tabs take the header row, and search sits on a second row above each type's own table. */
function OptionA() {
  const library = useLibrary<Kind>("memory");
  const kind = kinds[library.view];
  return (
    <Shell sidebar={<Sidebar layout="merged" current={library.view} />}>
      {library.open ? (
        <Detail
          item={library.open}
          back="Back to Library"
          onBack={() => library.setOpen(null)}
        />
      ) : (
        <Page
          header={
            <div className="th-toolbar">
              <KindSwitch
                value={library.view}
                options={typeOptions()}
                onChange={(view) => {
                  library.setView(view as Kind);
                  library.setQuery("");
                }}
              />
              <span className="th-toolbar__spacer" />
              <Action view={library.view} />
            </div>
          }
        >
          <div className="th-toolbar">
            <SearchField
              library={library}
              placeholder={`Search ${kind.label.toLocaleLowerCase()}`}
            />
            {filterSort}
          </div>
          <Results
            library={library}
            shown={kind.columns}
            person={kind.person}
          />
        </Page>
      )}
    </Shell>
  );
}

/** B. One table of everything: All first, a Type column, and only the columns every type shares. */
function OptionB() {
  const library = useLibrary<View>("all");
  const kind = library.view === "all" ? undefined : kinds[library.view];
  return (
    <Shell sidebar={<Sidebar layout="merged" current="memory" />}>
      {library.open ? (
        <Detail
          item={library.open}
          back="Back to Library"
          onBack={() => library.setOpen(null)}
        />
      ) : (
        <Page
          header={
            <div className="th-toolbar">
              <KindSwitch
                value={library.view}
                options={[
                  {
                    value: "all",
                    label: "All",
                    count: count("all", library.query),
                  },
                  ...typeOptions(library.query),
                ]}
                onChange={library.setView}
              />
              <SearchField library={library} placeholder="Search library" />
              {filterSort}
              <span className="th-toolbar__spacer" />
              <Action view={library.view} />
            </div>
          }
        >
          <Results
            library={library}
            shown={
              kind
                ? allColumns.filter((column) => column !== "type")
                : allColumns
            }
            person="Updated by"
          />
        </Page>
      )}
    </Shell>
  );
}

/** C. A sidebar group: Library is a heading over the four lists, and each list keeps its page. */
function OptionC() {
  const library = useLibrary<Kind>("memory");
  const kind = kinds[library.view];
  return (
    <Shell
      sidebar={
        <Sidebar
          layout="grouped"
          current={library.view}
          onKind={(view) => {
            library.setView(view);
            library.setQuery("");
            library.setOpen(null);
          }}
        />
      }
    >
      {library.open ? (
        <Detail
          item={library.open}
          back={`Back to ${kind.label}`}
          onBack={() => library.setOpen(null)}
        />
      ) : (
        <Page
          header={
            <div className="th-toolbar">
              <SearchField
                library={library}
                placeholder={`Search ${kind.label.toLocaleLowerCase()}`}
              />
              {filterSort}
              <span className="th-toolbar__spacer" />
              <Action view={library.view} />
            </div>
          }
        >
          <Results
            library={library}
            shown={kind.columns}
            person={kind.person}
          />
        </Page>
      )}
    </Shell>
  );
}

/** D. The type switch in the toolbar row: one row of controls, each type's own table, and search across all four. */
function OptionD() {
  const library = useLibrary<Kind>("memory");
  const kind = kinds[library.view];
  return (
    <Shell sidebar={<Sidebar layout="merged" current={library.view} />}>
      {library.open ? (
        <Detail
          item={library.open}
          back="Back to Library"
          onBack={() => library.setOpen(null)}
        />
      ) : (
        <Page
          header={
            <div className="th-toolbar">
              <KindSwitch
                value={library.view}
                options={typeOptions(library.query)}
                onChange={(view) => library.setView(view as Kind)}
              />
              <SearchField library={library} placeholder="Search library" />
              {filterSort}
              <span className="th-toolbar__spacer" />
              <Action view={library.view} />
            </div>
          }
        >
          <Results
            library={library}
            shown={kind.columns}
            person={kind.person}
          />
        </Page>
      )}
    </Shell>
  );
}

function Frame({ id, children }: { id: string; children: ReactNode }) {
  return (
    <div className="g-proof-scroll">
      <div className="g-proof g-proof--min" data-proof={id}>
        {children}
      </div>
    </div>
  );
}

type Notes = {
  better: string[];
  worse: string[];
  decide: string[];
  change: string[];
};

const options: readonly {
  id: string;
  title: string;
  why?: string;
  notes: Notes;
  Option: () => ReactNode;
}[] = [
  {
    id: "library-a",
    title: "A. Tabs inside Library",
    Option: OptionA,
    notes: {
      better: [
        "The sidebar drops from 8 items to 5.",
        "Each type keeps its own columns, filters, sort and empty states, so ResourceIndex stays as it is.",
        "Add skills shows beside the tabs only on Skills.",
      ],
      worse: [
        "Two rows of controls before the first row. The reserved banner slot falls between them.",
        "Search covers one tab, so finding “that sync note” can mean checking four tabs.",
        "The package has no tab strip; macOS uses a segmented control as tabs, so that is what this uses.",
      ],
      decide: [
        "Whether Library reopens on the last tab.",
        "Back says “Back to Library” and returns to the same tab.",
        "Home totals open Library on that tab.",
      ],
      change: [
        "project-navigation.tsx: one Library entry in place of four; the counts move into the tabs.",
        "types.ts and app.tsx: a library page plus its type; about a dozen setTab(kind) calls and the Back label.",
        "A tab row around resource-index.tsx. Medium-small.",
      ],
    },
  },
  {
    id: "library-b",
    title: "B. One table, filter by type",
    Option: OptionB,
    notes: {
      better: [
        "One search over everything, and All sorted by Last updated shows what changed across types.",
        "Skills gain the Updated column they lack today.",
        "One filter state instead of four.",
      ],
      worse: [
        "Shared columns only: Agent leaves the table and stays a filter.",
        "One person column has to mean “Updated by” for memories and “Created by” for the rest.",
        "Skills lose their sort by name; skill and list statuses rank by different rules and now sort together.",
        "Memories’ existing Kind filter (instruction file or memory) sits beside a Type filter.",
      ],
      decide: [
        "The person column’s meaning.",
        "Default sort for All.",
        "Whether Add skills shows on All. Here it shows only on Skills.",
      ],
      change: [
        "Everything in A, plus a merged page in index-pages.ts, cross-type filtering and sorting, one ranking for two status lists, and skill copy grouping only for skills.",
        "index-table.tsx gains Type and a per-kind person field. Large.",
      ],
    },
  },
  {
    id: "library-c",
    title: "C. Sidebar group",
    Option: OptionC,
    notes: {
      better: [
        "No new page or concept. Counts stay where people look for them today.",
        "Back still says “Back to Memories”, and every list behaves as it does now.",
      ],
      worse: [
        "Not a merge: the sidebar grows from 8 rows to 9 with the heading.",
        "No search across types.",
      ],
      decide: ["Whether the Library heading collapses."],
      change: [
        "project-navigation.tsx only: a heading and a second section. Small.",
      ],
    },
  },
  {
    id: "library-d",
    title: "D. Type switch in the toolbar",
    why: "It keeps A’s per-type tables in today’s single toolbar row, and search counts matches in every type, so the switch tells you where a result is.",
    Option: OptionD,
    notes: {
      better: [
        "One row of controls, so the table starts where it does today.",
        "Each type keeps its own columns, filters, sort and empty states.",
        "Type “sync”: the counts become matches per type.",
      ],
      worse: [
        "Four types, search and an action share 920px at the minimum size, so search gives up width first.",
        "A count means a total until you search, then a number of matches.",
        "No mixed view of everything; Home keeps that job.",
      ],
      decide: [
        "One search for all of Library, kept as you switch type. This build keeps it.",
        "Whether Library reopens on the last type.",
      ],
      change: [
        "A’s change, with the switch in index-toolbar.tsx instead of a tab row.",
        "Counting matches runs applyPageFilters per kind; skills search titles only, the others also path and agent. Medium.",
      ],
    },
  },
];

const facts: readonly (readonly [string, string, string, string, string])[] = [
  [
    "Columns",
    "Agent, Repository, Updated by, Updated, Status",
    "Repository, Shared by, Status",
    "Agent, Repository, Owner, Updated, Status",
    "Repository, Owner, Updated, Status",
  ],
  ["Default sort", "Last updated", "Name", "Last updated", "Last updated"],
  [
    "Filters",
    "Status, person, agent, repository, location, kind",
    "Status, person, repository, location",
    "Status, person, agent, repository, location, fork",
    "Status, person, repository, location",
  ],
  ["Toolbar action", "Refresh", "Add skills", "Refresh", "Refresh"],
  [
    "Row menu extras",
    "Review local update",
    "Move to global",
    "Copy session prompt, Create copy, Share handoff link",
    "Review local update",
  ],
  ["Sidebar", "Total", "Total (skill copies grouped)", "Total", "Total"],
];

const sidebars: readonly [SidebarLayout, string][] = [
  ["today", "Today"],
  ["merged", "A, B and D"],
  ["grouped", "C"],
];

function LibraryOptions() {
  return (
    <section id="library-options" className="g-section">
      <h2 className="g-section__title">Library options</h2>
      <p className="g-muted">
        Four ways to merge Memories, Skills, Sessions and Plans into one Library
        of tables. Each frame works: switch the type, search, and click a row to
        see where it leads. All four use the same 30 rows.
      </p>
      <p className="g-options-recommendation">
        <strong>Recommendation: D.</strong> It gives one Library item with the
        least new interface, because each type keeps today’s table and toolbar
        and search answers which type holds a result. B looks simpler but forces
        column, person and sort decisions the four types don’t share, and C
        isn’t a merge.
      </p>

      <h3 className="g-subtitle">How the four lists differ today</h3>
      <div className="g-options-facts">
        <table className="th-table g-table">
          <thead>
            <tr>
              <th className="th-table__head" scope="col">
                Today
              </th>
              {order.map((kind) => (
                <th key={kind} className="th-table__head" scope="col">
                  {kinds[kind].label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {facts.map(([name, ...values]) => (
              <tr key={name}>
                <th className="th-table__cell g-wrap" scope="row">
                  {name}
                </th>
                {values.map((value, index) => (
                  <td
                    key={order[index]}
                    className="th-table__cell th-table__cell--muted g-wrap"
                  >
                    {value}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h3 className="g-subtitle">Sidebar before and after</h3>
      <p className="g-muted">
        Canvas is Live renamed. Reviews shows only in projects that use
        permissions.
      </p>
      <div className="g-options-sidebars">
        {sidebars.map(([layout, label]) => (
          <figure key={layout} className="g-options-sidebar">
            <figcaption className="g-muted">{label}</figcaption>
            <div className="g-options-sidebar__frame">
              <div className="th-app__sidebar">
                <Sidebar layout={layout} current="memory" />
              </div>
            </div>
          </figure>
        ))}
      </div>

      {options.map(({ id, title, why, notes, Option }) => (
        <div key={id} className="g-options-option">
          <h3 className="g-subtitle">{title}</h3>
          {why && <p className="g-muted">{why}</p>}
          <dl className="g-options-notes">
            {(
              [
                ["Better", notes.better],
                ["Worse", notes.worse],
                ["To decide", notes.decide],
                ["Change in the app", notes.change],
              ] as const
            ).map(([label, lines]) => (
              <div key={label}>
                <dt className="g-options-notes__term">{label}</dt>
                {lines.map((line) => (
                  <dd key={line} className="g-options-notes__line">
                    {line}
                  </dd>
                ))}
              </div>
            ))}
          </dl>
          <Frame id={id}>
            <Option />
          </Frame>
        </div>
      ))}
    </section>
  );
}

addSection({
  id: "library-options",
  label: "Library options",
  Section: LibraryOptions,
});
