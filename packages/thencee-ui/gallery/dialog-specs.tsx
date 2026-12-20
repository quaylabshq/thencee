// The app's real dialogs rebuilt from package classes, with real copy. Each spec renders one dialog in any
// mode, records the words its "before" screenshot shows, and lists what was removed and what still says it.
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
  Choice,
  ChoiceGroup,
  Dialog,
  type Mode,
  Mono,
  Path,
  Select,
  Setting,
  type Status,
  Subject,
} from "./dialog-kit.js";

export type Kind = "Confirm" | "Notice" | "Form" | "Share" | "Review";

export type Spec = {
  id: string;
  name: string;
  kind: Kind;
  /** Modes beyond default, error and loading that this dialog has. */
  extra?: readonly Extra[];
  render: (mode: Mode) => ReactNode;
  /** Why the long-content state doesn’t apply, when the dialog shows no variable text. */
  longNote?: string;
};

type Extra = { mode: Mode; label: string };

const longRepo =
  "quaylabs-engineering-platform/desktop-release-automation-and-signing";
const longClone =
  "/Users/margarethe.vandersloot-okonkwo/Projects/long-workspace-long-workspace-long-workspace-long-workspace-long-workspace/desktop-release-automation-and-signing";
const longSession =
  "Review the migration plan for the sync queue and the retry policy before Friday’s release cut";
const longProject = "Thencee desktop and service release coordination";

// Before text lists what the screenshot shows outside fields; placeholders and field values count on neither side.

/** Error and progress text per mode, so every dialog maps modes to its own words. */
function statusFor(mode: Mode, error: string, busy: string): Status {
  if (mode === "error") return { kind: "error", text: error };
  if (mode === "loading") return { kind: "busy", text: busy };
  return null;
}

function connectRepository(mode: Mode) {
  const long = mode === "long";
  const busy = mode === "loading";
  return (
    <Dialog
      id={`connect-${mode}`}
      title="Connect repository"
      status={statusFor(mode, "Couldn’t connect. Try again.", "Connecting…")}
      actions={
        <Button variant="primary" busy={busy}>
          {mode === "error" ? "Try again" : "Connect repository"}
        </Button>
      }
    >
      <dl className="th-dl th-dl--plain">
        <div>
          <dt className="th-dl__term">Repository</dt>
          <dd className="th-dl__value">
            <Mono value={long ? longRepo : "fixtures/private-repo"} />
          </dd>
        </div>
        <div>
          <dt className="th-dl__term">Clone to</dt>
          <dd className="th-dl__value">
            <span className="th-row">
              <span className="th-row__fill">
                <Path
                  value={
                    long
                      ? longClone
                      : "/Projects/long-workspace-long-workspace-long-workspace-long-workspace-long-workspace-/private-repo"
                  }
                />
              </span>
              <Button size="sm" disabled={busy}>
                Change
              </Button>
            </span>
          </dd>
        </div>
      </dl>
    </Dialog>
  );
}

function shareLink(mode: Mode) {
  const long = mode === "long";
  const busy = mode === "loading";
  const subject = (
    <Subject
      icon={<MessagesSquare aria-hidden="true" />}
      name={long ? longSession : "Private session notes"}
      meta={long ? "Claude Code · 1,284 messages" : "Codex · 5 messages"}
    />
  );
  if (mode === "done")
    return (
      <Dialog
        id="share-link-done"
        title="Link ready"
        subject={subject}
        status={null}
        actions={
          <>
            <Button>Preview in browser</Button>
            <Button variant="primary">
              <Copy aria-hidden="true" />
              Copy link
            </Button>
          </>
        }
      >
        <dl className="th-dl th-dl--plain">
          <div>
            <dt className="th-dl__term">Link</dt>
            <dd className="th-dl__value">
              <Path value="https://share.thencee.app/h/7Qm2vX9kLp4RtN8sWc3yZ" />
            </dd>
          </div>
          <div>
            <dt className="th-dl__term">Visible to</dt>
            <dd className="th-dl__value">Team</dd>
          </div>
          <div>
            <dt className="th-dl__term">Includes</dt>
            <dd className="th-dl__value">5 messages, 1 tool call</dd>
          </div>
          <div>
            <dt className="th-dl__term">Redacted</dt>
            <dd className="th-dl__value">2 secrets</dd>
          </div>
          <div>
            <dt className="th-dl__term">Expires</dt>
            <dd className="th-dl__value">December 26</dd>
          </div>
        </dl>
      </Dialog>
    );
  return (
    <Dialog
      id={`share-link-${mode}`}
      title="Share link"
      subject={subject}
      status={statusFor(mode, "Couldn’t create. Try again.", "Creating link…")}
      actions={
        <>
          <Button variant="primary" busy={busy}>
            Create link
          </Button>
        </>
      }
    >
      <div className="th-stack">
        <div className="th-field">
          <label className="th-field__label" htmlFor={`note-${mode}`}>
            Note
          </label>
          <input
            id={`note-${mode}`}
            className="th-input"
            placeholder="Optional"
            disabled={busy}
            defaultValue={
              long
                ? "Start with the retry policy section; the queue migration depends on it and the rollback steps are still unverified."
                : undefined
            }
          />
        </div>
        <ChoiceGroup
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
    </Dialog>
  );
}

function fileNotice(mode: Mode) {
  const busy = mode === "loading";
  return (
    <Dialog
      id={`file-paths-${mode}`}
      size="sm"
      title="File paths in automatic sharing"
      description="Automatically shared sessions include project file paths, which teammates can see. Sharing continues either way."
      status={statusFor(mode, "Couldn’t save. Try again.", "Saving…")}
      actions={
        <>
          <Button variant="primary" busy={busy}>
            Don’t show again
          </Button>
        </>
      }
    />
  );
}

function archiveProject(mode: Mode) {
  const busy = mode === "loading";
  return (
    <Dialog
      id={`archive-${mode}`}
      size="sm"
      title="Archive project?"
      subject={
        <Subject
          icon={<Folder aria-hidden="true" />}
          name={mode === "long" ? longProject : "Product"}
        />
      }
      description="Sync pauses until you restore it in Settings."
      status={statusFor(mode, "Couldn’t archive. Try again.", "Archiving…")}
      actions={
        <>
          <Button variant="primary" busy={busy}>
            Archive project
          </Button>
        </>
      }
    />
  );
}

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
  hint: (
    <Path
      value={`/Users/margarethe.vandersloot-okonkwo/Projects/long-workspace-long-workspace/${name}`}
    />
  ),
  checked: index === 0,
}));

const sharingOptions = ["Share automatically", "Only when asked"] as const;

const sharingDefaults = [
  ["Memories", "Share automatically"],
  ["Sessions", "Only when asked"],
  ["Plans", "Only when asked"],
  ["Skills", "Share automatically"],
] as const;

function createProject(mode: Mode) {
  const long = mode === "long";
  const busy = mode === "loading";
  return (
    <Dialog
      id={`create-${mode}`}
      title="Create project"
      status={statusFor(
        mode,
        "Couldn’t create. Try again.",
        "Creating project…",
      )}
      actions={
        <>
          <Button variant="primary" busy={busy}>
            Create project
          </Button>
        </>
      }
    >
      <div className="th-stack">
        <div className="th-field">
          <label className="th-field__label" htmlFor={`project-name-${mode}`}>
            Name
          </label>
          <input
            id={`project-name-${mode}`}
            className="th-input"
            disabled={busy}
            defaultValue={
              long
                ? "Thencee desktop and service release coordination for the winter launch"
                : "Product"
            }
          />
        </div>
        {long ? (
          <FolderList disabled={busy} />
        ) : (
          <fieldset className="th-choice" disabled={busy}>
            <FolderLegend />
            <div className="th-choice__options">
              <div className="th-choice__item">
                <span className="th-choice__text">
                  <span className="th-choice__hint">No recent projects</span>
                </span>
              </div>
            </div>
          </fieldset>
        )}
        <fieldset className="th-choice">
          <legend className="th-choice__legend">Sharing</legend>
          <dl className="th-dl th-dl--plain">
            {sharingDefaults.map(([kind, value]) => (
              <div key={kind}>
                <dt className="th-dl__term">{kind}</dt>
                <dd className="th-dl__value">
                  <Select
                    label={kind}
                    options={sharingOptions}
                    initial={value}
                    disabled={busy}
                    fit
                  />
                </dd>
              </div>
            ))}
          </dl>
        </fieldset>
      </div>
    </Dialog>
  );
}

function FolderLegend() {
  return (
    <legend className="th-choice__legend">
      Folders
      <span className="th-row">
        <Button size="sm">Add folder</Button>
        <Button size="sm">Scan for projects</Button>
      </span>
    </legend>
  );
}

function FolderList({ disabled }: { disabled: boolean }) {
  return (
    <fieldset className="th-choice" disabled={disabled}>
      <FolderLegend />
      <ChoiceList type="checkbox" options={recentFolders} />
    </fieldset>
  );
}

function ChoiceList({
  type,
  options,
}: {
  type: "radio" | "checkbox";
  options: readonly { title: string; hint?: ReactNode; checked?: boolean }[];
}) {
  return (
    <div className="th-choice__options th-choice__options--scroll">
      {options.map((option) => (
        <Choice
          key={option.title}
          name={option.title}
          type={type}
          {...option}
        />
      ))}
    </div>
  );
}

function invite(mode: Mode) {
  const long = mode === "long";
  const busy = mode === "loading";
  return (
    <Dialog
      id={`invite-${mode}`}
      title="Invite teammate"
      subject={
        <Subject
          icon={<Folder aria-hidden="true" />}
          name={long ? longProject : "Product"}
        />
      }
      status={statusFor(mode, "Couldn’t send. Try again.", "Sending invite…")}
      actions={
        <>
          <Button variant="primary" busy={busy}>
            Send invite
          </Button>
        </>
      }
    >
      <div className="th-stack">
        <div className="th-row">
          <div
            className="th-segmented"
            role="radiogroup"
            aria-label="Invite by"
          >
            <button
              type="button"
              role="radio"
              className="th-segmented__item"
              aria-checked="true"
              disabled={busy}
            >
              Email
            </button>
            <button
              type="button"
              role="radio"
              className="th-segmented__item"
              aria-checked="false"
              disabled={busy}
            >
              Link
            </button>
          </div>
        </div>
        <div className="th-field">
          <label className="th-field__label" htmlFor={`invite-email-${mode}`}>
            Email
          </label>
          <span className="th-input">
            <Mail aria-hidden="true" />
            <input
              id={`invite-email-${mode}`}
              className="th-input__control"
              type="email"
              disabled={busy}
              placeholder="teammate@example.com"
              defaultValue={
                long
                  ? "margarethe.vandersloot-okonkwo@engineering.quaylabs-example.com"
                  : "sam@example.com"
              }
            />
          </span>
          <span className="th-field__message" data-one-line>
            They sign in with this address. Expires in 24 hours.
          </span>
        </div>
        <ChoiceGroup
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
  return (
    <Dialog
      id={`canvas-${mode}`}
      title="Share session"
      subject={
        <Subject
          icon={<MessagesSquare aria-hidden="true" />}
          name={long ? longSession : "Review the migration"}
          meta="Claude"
        />
      }
      status={statusFor(mode, "Couldn’t share. Try again.", "Sharing…")}
      actions={
        <>
          <Button disabled={busy}>Preview</Button>
          <Button variant="primary" busy={busy}>
            Share session
          </Button>
        </>
      }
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
        <details
          className="th-disclosure"
          open={mode === "options" || undefined}
        >
          <summary className="th-disclosure__summary">
            <SlidersHorizontal aria-hidden="true" />
            <span className="th-disclosure__label">Options</span>
            <span className="th-disclosure__value">
              {long || mode === "options"
                ? "Previews off · 3 watch only"
                : "Previews off"}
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
            <fieldset className="th-choice">
              <legend className="th-choice__legend">Watch only</legend>
              <ChoiceList type="checkbox" options={teammates} />
            </fieldset>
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
    extra: [{ mode: "done", label: "Link ready" }],
    render: shareLink,
  },
  {
    id: "file-paths",
    name: "File paths in automatic sharing",
    kind: "Notice",
    longNote:
      "Doesn’t apply: the notice shows no name, path or count that can grow.",
    render: fileNotice,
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
  {
    id: "invite",
    name: "Invite teammate",
    kind: "Form",
    render: invite,
  },
  {
    id: "canvas-share",
    name: "Share session (Canvas)",
    kind: "Share",
    extra: [{ mode: "options", label: "Options open" }],
    render: canvasShare,
  },
];
