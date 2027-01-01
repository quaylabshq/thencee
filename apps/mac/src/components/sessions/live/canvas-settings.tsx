import { useLayoutEffect, useRef, useState } from "react";
import { LockIcon, UsersIcon } from "lucide-react";
import { PermissionSelect } from "../../access/permission-select.js";
import { Button } from "../../ui/button.js";
import { Modal } from "../../ui/modal.js";
import { SegmentedControl } from "../../ui/segmented-control.js";
import { Switch } from "../../ui/switch.js";
import { TextField } from "../../ui/text-field.js";

export type Role = "prompt" | "view";
export type Person = {
  userId: string;
  name: string;
  role: Role;
  removable?: boolean;
};
export type CanvasChanges = {
  title: string;
  team: boolean;
  roles: Record<string, Role>;
  removed: string[];
  shareDetails: boolean;
  shareCatalog: boolean;
};

const roleName = { prompt: "Can prompt", view: "Can view" } as const;

export function CanvasSettings({
  title: initialTitle,
  owner,
  people: initialPeople,
  ownerName,
  shared,
  pending,
  canShare,
  locked,
  catalog,
  shareDetails: initialDetails,
  shareCatalog: initialCatalog,
  disabledReason,
  shareBlocked,
  close,
  apply,
  closeCanvas,
}: {
  title: string;
  owner: boolean;
  people: Person[];
  ownerName?: string;
  shared: boolean;
  pending?: boolean;
  canShare: boolean;
  locked?: string;
  catalog: boolean;
  shareDetails: boolean;
  shareCatalog: boolean;
  disabledReason?: string;
  shareBlocked?: string;
  close: () => void;
  apply: (changes: CanvasChanges) => Promise<void>;
  closeCanvas?: () => void;
}) {
  const [title, rename] = useState(initialTitle);
  const [team, setTeam] = useState(shared || !!pending);
  const [roles, setRoles] = useState<Record<string, Role>>(() =>
    Object.fromEntries(
      initialPeople.map((p) => [p.userId, locked ? "view" : p.role]),
    ),
  );
  const [removed, setRemoved] = useState<string[]>([]);
  const [details, setDetails] = useState(initialDetails);
  const [context, setContext] = useState(initialCatalog);
  const [confirming, confirm] = useState<"save" | "stop">();
  const backButton = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, show] = useState("");
  const people = initialPeople.filter((p) => !removed.includes(p.userId));
  const fixed = shared || !owner;

  const changed =
    title.trim() !== initialTitle ||
    team !== (shared || !!pending) ||
    removed.length > 0 ||
    (team &&
      !shared &&
      (details !== initialDetails || context !== initialCatalog)) ||
    initialPeople.some((p) => (locked ? "view" : p.role) !== roles[p.userId]);
  const losing = (shared && !team) || removed.length > 0;

  useLayoutEffect(() => {
    if (confirming) backButton.current?.focus();
  }, [confirming]);

  async function save() {
    setBusy(true);
    show("");
    try {
      await apply({
        title: title.trim(),
        team: confirming !== "stop" && team,
        roles,
        removed,
        shareDetails: details,
        shareCatalog: catalog && context,
      });
      close();
    } catch (e) {
      confirm(undefined);
      show(String(e).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  }
  const dismiss = () => {
    if (!busy) close();
  };

  if (confirming) {
    const gone = initialPeople.filter((p) => removed.includes(p.userId));
    const stopping = shared && (confirming === "stop" || !team);
    return (
      <Modal
        title={stopping ? "Stop sharing?" : "Remove access?"}
        className="live-dialog canvas-settings canvas-confirm"
        fullWidthError
        closeDisabled={busy}
        onClose={dismiss}
        error={error}
        footer={
          <>
            <Button
              ref={backButton}
              disabled={busy}
              onClick={() => confirm(undefined)}
            >
              Back
            </Button>
            <Button
              className="canvas-danger"
              data-danger
              disabled={busy}
              onClick={() => void save()}
            >
              {stopping ? "Stop sharing" : "Remove access"}
            </Button>
          </>
        }
      >
        <p className="canvas-confirm-text">
          {stopping
            ? "Teammates lose access to this canvas. Your agent keeps running on this Mac."
            : `${gone.map((p) => p.name).join(", ")} ${gone.length > 1 ? "lose" : "loses"} access to this canvas.`}
        </p>
      </Modal>
    );
  }

  const note = !owner
    ? undefined
    : !canShare
      ? "Sharing not allowed"
      : shareBlocked && !shared
        ? shareBlocked
        : team && locked
          ? locked
          : undefined;
  const hint = shared
    ? `Shared · ${people.length} ${people.length === 1 ? "person" : "people"}`
    : pending && team
      ? "Goes live with your first message"
      : undefined;
  const showPeople = team && people.length > 0;
  const showOptions = owner && team && !locked;
  const leaving = !owner
    ? undefined
    : shared
      ? "stop"
      : closeCanvas && !(locked && team)
        ? "close"
        : undefined;

  return (
    <Modal
      title="Canvas settings"
      className="live-dialog canvas-settings"
      fullWidthError
      closeDisabled={busy}
      onClose={dismiss}
      error={error}
      footer={
        owner ? (
          <>
            {note && <span className="canvas-settings-note">{note}</span>}
            <Button
              variant="primary"
              disabled={busy || !title.trim() || !changed || !!disabledReason}
              onClick={() => (losing ? confirm("save") : void save())}
            >
              Save
            </Button>
          </>
        ) : (
          <Button variant="primary" onClick={close}>
            Done
          </Button>
        )
      }
    >
      <div className="canvas-settings-body">
        <TextField
          label="Name"
          disabled={busy || !owner || !!disabledReason}
          value={title}
          maxLength={120}
          onChange={(e) => rename(e.target.value)}
        />
        {owner && canShare && (
          <div className="canvas-settings-group">
            <span className="canvas-settings-label">
              Who can see this
              {hint && <small>{hint}</small>}
            </span>
            <SegmentedControl
              label="Who can see this"
              className="canvas-visibility"
              value={team ? "team" : "me"}
              disabled={busy || !!disabledReason}
              onChange={(value) => setTeam(value === "team")}
              options={[
                {
                  value: "me",
                  label: (
                    <>
                      <LockIcon size={14} aria-hidden="true" />
                      Only me
                    </>
                  ),
                },
                {
                  value: "team",
                  disabled: !shared && !!shareBlocked && !team,
                  label: (
                    <>
                      <UsersIcon size={14} aria-hidden="true" />
                      Team
                    </>
                  ),
                },
              ]}
            />
          </div>
        )}
        {(showPeople || !owner) && (
          <div className="canvas-settings-group">
            <span className="canvas-settings-label canvas-settings-heading">
              Access
            </span>
            <div className="canvas-settings-card" role="list">
              {!owner && ownerName && (
                <PersonRow name={ownerName}>
                  <span className="canvas-role-text">Owner</span>
                </PersonRow>
              )}
              {people.map((person) => (
                <PersonRow key={person.userId} name={person.name}>
                  {owner && !locked ? (
                    <RoleMenu
                      name={person.name}
                      role={roles[person.userId] ?? "prompt"}
                      disabled={busy}
                      pick={(role) =>
                        setRoles({ ...roles, [person.userId]: role })
                      }
                      remove={
                        shared && person.removable
                          ? () => setRemoved([...removed, person.userId])
                          : undefined
                      }
                    />
                  ) : (
                    <span className="canvas-role-text">
                      {roleName[roles[person.userId] ?? person.role]}
                    </span>
                  )}
                </PersonRow>
              ))}
            </div>
          </div>
        )}
        {owner && (showOptions || leaving) && (
          <div className="canvas-settings-group">
            <span className="canvas-settings-label canvas-settings-heading">
              Advanced
            </span>
            <div className="canvas-settings-card">
              {showOptions && (
                <Option
                  title="Tool previews"
                  detail="Redacted tool input and output"
                >
                  <Switch
                    aria-label="Tool previews"
                    checked={details}
                    disabled={busy || fixed}
                    onChange={(e) => setDetails(e.target.checked)}
                  />
                </Option>
              )}
              {showOptions && catalog && (
                <Option
                  title="Project context"
                  detail="Skill, tool and file names"
                >
                  <Switch
                    aria-label="Project context"
                    checked={context}
                    disabled={busy || fixed}
                    onChange={(e) => setContext(e.target.checked)}
                  />
                </Option>
              )}
              {leaving === "stop" && (
                <Option title="Stop sharing" detail="Teammates lose access.">
                  <Button
                    size="sm"
                    className="canvas-danger"
                    disabled={busy}
                    onClick={() => confirm("stop")}
                  >
                    Stop sharing
                  </Button>
                </Option>
              )}
              {leaving === "close" && (
                <Option title="Close Canvas" detail="A copy stays in Sessions.">
                  <Button
                    size="sm"
                    className="canvas-danger"
                    disabled={busy}
                    onClick={closeCanvas}
                  >
                    Close canvas
                  </Button>
                </Option>
              )}
            </div>
          </div>
        )}
        {disabledReason && (
          <p className="canvas-settings-reason">{disabledReason}</p>
        )}
      </div>
    </Modal>
  );
}

function PersonRow({
  name,
  children,
}: {
  name: string;
  children: React.ReactNode;
}) {
  return (
    <div className="canvas-person" role="listitem">
      <span className="canvas-avatar" aria-hidden="true">
        {name.trim().charAt(0).toUpperCase()}
      </span>
      <span className="canvas-person-name">{name}</span>
      {children}
    </div>
  );
}

function Option({
  title,
  detail,
  children,
}: {
  title: string;
  detail: string;
  children: React.ReactNode;
}) {
  return (
    <div className="canvas-option">
      <span className="canvas-option-text">
        <span>{title}</span>
        <small>{detail}</small>
      </span>
      {children}
    </div>
  );
}

function RoleMenu({
  name,
  role,
  disabled,
  pick,
  remove,
}: {
  name: string;
  role: Role;
  disabled: boolean;
  pick: (role: Role) => void;
  remove?: () => void;
}) {
  return (
    <div className="canvas-role">
      <PermissionSelect<Role | "remove">
        label={`${name}: ${roleName[role]}`}
        value={role}
        disabled={disabled}
        onChange={(next) => (next === "remove" ? remove?.() : pick(next))}
        options={[
          { value: "prompt", label: roleName.prompt },
          { value: "view", label: roleName.view },
          ...(remove
            ? [
                {
                  value: "remove" as const,
                  label: "Remove access",
                  danger: true,
                },
              ]
            : []),
        ]}
      />
    </div>
  );
}
