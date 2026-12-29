// The app's real dialogs rebuilt from package classes, with real copy. Each spec renders one dialog in any mode.
import {
  ChevronRight,
  Copy,
  Folder,
  Mail,
  MessagesSquare,
  SlidersHorizontal,
} from "lucide-react";
import type { ReactNode } from "react";
import {
  Button,
  Dialog,
  Fact,
  Group,
  type Mode,
  Mono,
  Path,
  Select,
  Setting,
} from "./dialog-kit.js";
import { Field } from "./field.js";

export type Spec = {
  id: string;
  name: string;
  kind: "Confirm" | "Notice" | "Form" | "Share";
  render: (mode: Mode) => ReactNode;
  /** A mode beyond default, error and loading that this dialog has. */
  extra?: { mode: Mode; label: string };
  /** Why the long-content state doesn’t apply, when the dialog shows no variable text. */
  longNote?: string;
};

const home = "/Users/margarethe.vandersloot-okonkwo/Projects";
const longWorkspace =
  "long-workspace-long-workspace-long-workspace-long-workspace-long-workspace";
const longRepo =
  "quaylabs-engineering-platform/desktop-release-automation-and-signing";
const longSession =
  "Review the migration plan for the sync queue and the retry policy before Friday’s release cut";
const longProject = "Thencee desktop and service release coordination";

function connectRepository(mode: Mode) {
  const long = mode === "long";
  return (
    <Dialog
      mode={mode}
      title="Connect repository"
      error="Couldn’t connect. Try again."
      progress="Connecting…"
      primary={mode === "error" ? "Try again" : "Connect repository"}
    >
      <dl className="th-dl th-dl--plain">
        <Fact term="Repository">
          <Mono value={long ? longRepo : "fixtures/private-repo"} />
        </Fact>
        <Fact term="Clone to">
          <span className="th-row">
            <span className="th-row__fill">
              <Path
                value={
                  long
                    ? `${home}/${longWorkspace}/desktop-release-automation-and-signing`
                    : `/Projects/${longWorkspace}-/private-repo`
                }
              />
            </span>
            <Button size="sm" disabled={mode === "loading"}>
              Change
            </Button>
          </span>
        </Fact>
      </dl>
    </Dialog>
  );
}

function shareLink(mode: Mode) {
  const long = mode === "long";
  const busy = mode === "loading";
  const done = mode === "done";
  return (
    <Dialog
      mode={mode}
      title={done ? "Link ready" : "Share link"}
      icon={MessagesSquare}
      subject={long ? longSession : "Private session notes"}
      meta={long ? "Claude Code · 1,284 messages" : "Codex · 5 messages"}
      error="Couldn’t create. Try again."
      progress="Creating link…"
      secondary={done ? "Preview in browser" : undefined}
      primary={
        done ? (
          <>
            <Copy aria-hidden="true" />
            Copy link
          </>
        ) : (
          "Create link"
        )
      }
    >
      {done ? (
        <dl className="th-dl th-dl--plain">
          <Fact term="Link">
            <Path value="https://share.thencee.app/h/7Qm2vX9kLp4RtN8sWc3yZ" />
          </Fact>
          <Fact term="Visible to">Team</Fact>
          <Fact term="Includes">5 messages, 1 tool call</Fact>
          <Fact term="Redacted">2 secrets</Fact>
          <Fact term="Expires">December 26</Fact>
        </dl>
      ) : (
        <div className="th-stack">
          <Field
            label="Note"
            placeholder="Optional"
            disabled={busy}
            defaultValue={
              long
                ? "Start with the retry policy section; the queue migration depends on it and the rollback steps are still unverified."
                : undefined
            }
          />
          <Group
            legend="Visible to"
            meta="Expires in 7 days"
            disabled={busy}
            options={[
              { title: "Team", hint: "Sign-in required", checked: true },
              { title: "Anyone with the link", hint: "No sign-in" },
            ]}
          />
          <div className="th-choice__options">
            <Setting
              title="Include tool calls"
              hint={`${long ? "214" : "1"} available, redacted and trimmed.`}
              disabled={busy}
            />
          </div>
        </div>
      )}
    </Dialog>
  );
}

const fileNotice = (mode: Mode) => (
  <Dialog
    mode={mode}
    small
    title="File paths in automatic sharing"
    description="Automatically shared sessions include project file paths, which teammates can see. Sharing continues either way."
    error="Couldn’t save. Try again."
    progress="Saving…"
    primary="Don’t show again"
  />
);

const archiveProject = (mode: Mode) => (
  <Dialog
    mode={mode}
    small
    title="Archive project?"
    icon={Folder}
    subject={mode === "long" ? longProject : "Product"}
    description="Sync pauses until you restore it in Settings."
    error="Couldn’t archive. Try again."
    progress="Archiving…"
    primary="Archive project"
  />
);

const recentFolders = [
  "thencee-desktop",
  "thencee-api",
  "thencee-dashboard",
  "release-notes",
  "design-system-research-and-benchmarks-for-the-desktop-redesign",
  "fixtures",
  "private-repo",
  "playground",
  "website",
].map((name, index) => ({
  title: name,
  hint: <Path value={`${home}/long-workspace-long-workspace/${name}`} />,
  checked: index === 0,
}));

const sharing = ["Share automatically", "Only when asked"] as const;
const sharingDefaults = [
  ["Memories", sharing[0]],
  ["Sessions", sharing[1]],
  ["Plans", sharing[1]],
  ["Skills", sharing[0]],
] as const;

function createProject(mode: Mode) {
  const long = mode === "long";
  const busy = mode === "loading";
  return (
    <Dialog
      mode={mode}
      title="Create project"
      error="Couldn’t create. Try again."
      progress="Creating project…"
      primary="Create project"
    >
      <div className="th-stack">
        <Field
          label="Name"
          disabled={busy}
          defaultValue={
            long ? `${longProject} for the winter launch` : "Product"
          }
        />
        <Group
          legend={
            <>
              Folders
              <span className="th-row">
                <Button size="sm">Add folder</Button>
                <Button size="sm">Scan for projects</Button>
              </span>
            </>
          }
          type="checkbox"
          disabled={busy}
          scroll
          options={long ? recentFolders : undefined}
        >
          {!long && (
            <div className="th-choice__options">
              <div className="th-choice__item">
                <span className="th-choice__text">
                  <span className="th-choice__hint">No recent projects</span>
                </span>
              </div>
            </div>
          )}
        </Group>
        <Group legend="Sharing">
          <dl className="th-dl th-dl--plain">
            {sharingDefaults.map(([kind, value]) => (
              <Fact key={kind} term={kind}>
                <Select
                  label={kind}
                  options={sharing}
                  initial={value}
                  disabled={busy}
                />
              </Fact>
            ))}
          </dl>
        </Group>
      </div>
    </Dialog>
  );
}

function invite(mode: Mode) {
  const long = mode === "long";
  const busy = mode === "loading";
  return (
    <Dialog
      mode={mode}
      title="Invite teammate"
      icon={Folder}
      subject={long ? longProject : "Product"}
      error="Couldn’t send. Try again."
      progress="Sending invite…"
      primary="Send invite"
    >
      <div className="th-stack">
        <div className="th-row">
          <div
            className="th-segmented"
            role="radiogroup"
            aria-label="Invite by"
          >
            {["Email", "Link"].map((by, index) => (
              <button
                key={by}
                type="button"
                role="radio"
                className="th-segmented__item"
                aria-checked={index === 0 ? "true" : "false"}
                disabled={busy}
              >
                {by}
              </button>
            ))}
          </div>
        </div>
        <Field
          label="Email"
          icon={<Mail />}
          message="They sign in with this address. Expires in 24 hours."
          type="email"
          disabled={busy}
          placeholder="teammate@example.com"
          defaultValue={
            long
              ? "margarethe.vandersloot-okonkwo@engineering.quaylabs-example.com"
              : "sam@example.com"
          }
        />
        <Group
          legend="Access"
          disabled={busy}
          options={[
            {
              title: "View",
              hint: "Read and post in the Inbox",
              checked: true,
            },
            { title: "Edit", hint: "Also share to the team" },
          ]}
        />
      </div>
    </Dialog>
  );
}

const teammates = [
  "Maya Chen",
  "Ravi Kumar",
  "Dana Whitfield",
  "Margarethe Vandersloot-Okonkwo",
  "Sam Ortiz",
  "Priya Natarajan",
  "Jonas Albrecht",
  "Lea Moreau",
  "Tomás Herrera",
].map((name, index) => ({ title: name, checked: index < 3 }));

function canvasShare(mode: Mode) {
  const long = mode === "long";
  const busy = mode === "loading";
  const open = mode === "options";
  return (
    <Dialog
      mode={mode}
      title="Share session"
      icon={MessagesSquare}
      subject={long ? longSession : "Review the migration"}
      meta="Claude"
      error="Couldn’t share. Try again."
      progress="Sharing…"
      secondary="Preview"
      primary="Share session"
    >
      <div className="th-stack th-stack--gap-2">
        <div className="th-choice__options">
          <Setting
            title="Let editors prompt"
            hint="Runs as you, no approval. 8 seconds to cancel."
            on
            disabled={busy}
          />
        </div>
        <details className="th-disclosure" open={open || undefined}>
          <summary className="th-disclosure__summary">
            <SlidersHorizontal aria-hidden="true" />
            <span className="th-disclosure__label">Options</span>
            <span className="th-disclosure__value">
              {long || open ? "Previews off · 3 watch only" : "Previews off"}
            </span>
            <ChevronRight aria-hidden="true" />
          </summary>
          <div className="th-disclosure__body">
            <div className="th-choice__options">
              <Setting
                title="Include tool previews"
                hint="May show private code."
              />
              <Setting
                title="Share skills and file paths"
                hint="File contents stay on this Mac."
                on
              />
            </div>
            <Group
              legend="Watch only"
              type="checkbox"
              scroll
              options={teammates}
            />
          </div>
        </details>
      </div>
    </Dialog>
  );
}

export const specs: readonly Spec[] = [
  {
    id: "connect-repository",
    name: "Connect repository",
    kind: "Form",
    render: connectRepository,
  },
  {
    id: "share-link",
    name: "Share link",
    kind: "Share",
    render: shareLink,
    extra: { mode: "done", label: "Link ready" },
  },
  {
    id: "file-paths",
    name: "File paths in automatic sharing",
    kind: "Notice",
    render: fileNotice,
    longNote:
      "Doesn’t apply: the notice shows no name, path or count that can grow.",
  },
  {
    id: "archive-project",
    name: "Archive project",
    kind: "Confirm",
    render: archiveProject,
  },
  {
    id: "create-project",
    name: "Create project",
    kind: "Form",
    render: createProject,
  },
  { id: "invite", name: "Invite teammate", kind: "Form", render: invite },
  {
    id: "canvas-share",
    name: "Share session (Canvas)",
    kind: "Share",
    render: canvasShare,
    extra: { mode: "options", label: "Options open" },
  },
];
