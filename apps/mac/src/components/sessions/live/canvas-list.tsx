import React from "react";
import {
  ChevronRightIcon,
  GitBranchIcon,
  PlusIcon,
  UserIcon,
} from "lucide-react";
import { Button } from "../../ui/button.js";
import { Icon } from "../../ui/icon.js";
import { IconButton } from "../../ui/icon-button.js";
import type { IconGlyph } from "../../ui/icons.js";
import { SourceLabel } from "../../projects/source-label.js";
import { memberInitials } from "./sender.js";
import type { Provider } from "./session.js";

export type CanvasRow = {
  key: string;
  title: string;
  source: Provider;
  /** Full description, used as the accessible name and tooltip. */
  detail: string;
  active: boolean;
  /** "Shared by …", shown as an avatar. */
  sharedBy?: string;
  owner?: string;
  fork?: boolean;
  onOpen: () => void;
};
export type CanvasGroup = { name: string; icon: IconGlyph; rows: CanvasRow[] };

/** The list of canvases beside the open one: a title row and groups that fold. */
export function CanvasList({
  groups,
  collapsed,
  onToggleGroup,
  onCreate,
  canCreate,
  busy,
  hidden,
  children,
}: {
  groups: CanvasGroup[];
  collapsed: string[];
  onToggleGroup: (name: string) => void;
  onCreate: (event: React.MouseEvent<HTMLButtonElement>) => void;
  canCreate: boolean;
  busy: boolean;
  hidden?: boolean;
  /** Status and error lines, shown above the groups. */
  children?: React.ReactNode;
}) {
  return (
    <aside className="live-directory" hidden={hidden}>
      <div className="live-toolbar" data-tauri-drag-region>
        <strong>Canvas</strong>
        <IconButton
          icon={PlusIcon}
          size="sm"
          variant="tertiary"
          aria-label="New Canvas"
          title="New Canvas"
          disabled={!canCreate || busy}
          onClick={onCreate}
        />
      </div>
      <div className="live-list">
        {children}
        {groups.map((group) => {
          const closed = collapsed.includes(group.name);
          return (
            <details key={group.name} open={!closed}>
              <summary
                onClick={(event) => {
                  event.preventDefault();
                  onToggleGroup(group.name);
                }}
              >
                <h3>
                  <Icon icon={group.icon} size="sm" />
                  <span>
                    {group.name}
                    {closed && ` · ${group.rows.length}`}
                  </span>
                  <ChevronRightIcon size={14} aria-hidden="true" />
                </h3>
              </summary>
              {group.rows.map((row) => (
                <Button
                  className="live-option"
                  title={row.detail}
                  aria-label={row.detail}
                  key={row.key}
                  aria-current={row.active ? "true" : undefined}
                  onClick={row.onOpen}
                  disabled={busy}
                >
                  <SourceLabel source={row.source} />
                  <strong>{row.title}</strong>
                  {row.fork && (
                    <Icon icon={GitBranchIcon} size="sm" variant="secondary" />
                  )}
                  {row.sharedBy && (
                    <span
                      className="live-option-owner"
                      title={row.sharedBy}
                      aria-hidden="true"
                    >
                      {row.owner ? (
                        <bdi>{memberInitials(row.owner)}</bdi>
                      ) : (
                        <Icon icon={UserIcon} size="sm" />
                      )}
                    </span>
                  )}
                </Button>
              ))}
            </details>
          );
        })}
      </div>
    </aside>
  );
}
