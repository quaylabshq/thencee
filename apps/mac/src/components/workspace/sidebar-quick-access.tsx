import {
  CirclePlusIcon,
  FolderCogIcon,
  SettingsIcon,
  UserPlusIcon,
} from "lucide-react";
import { type IconGlyph } from "../ui/icons.js";

function QuickAction({
  icon: Icon,
  text,
  label,
  run,
  collapsed,
  selected,
}: {
  icon: IconGlyph;
  text: string;
  label: string;
  run: () => void;
  collapsed: boolean;
  selected?: boolean;
}) {
  return (
    <button
      type="button"
      className="navigation-action"
      aria-label={label}
      aria-current={selected ? "page" : undefined}
      title={collapsed ? label : undefined}
      onClick={(event) => {
        event.currentTarget.focus();
        run();
      }}
    >
      <Icon className="navigation-action-icon" size={16} aria-hidden="true" />
      <span>{text}</span>
    </button>
  );
}

export function SidebarQuickAccess({
  collapsed,
  settingsActive = false,
  projectSettingsActive = false,
  onSettings,
  onManageProject,
  onCreate,
  onJoin,
}: {
  collapsed: boolean;
  settingsActive?: boolean;
  projectSettingsActive?: boolean;
  onSettings: () => void;
  onManageProject?: () => void;
  onCreate: () => void;
  onJoin: () => void;
}) {
  const entries = [
    {
      label: "Settings",
      text: "Settings",
      icon: SettingsIcon,
      run: onSettings,
      selected: settingsActive,
    },
    ...(onManageProject
      ? [
          {
            label: "Manage project",
            text: "Manage project",
            icon: FolderCogIcon,
            run: onManageProject,
            selected: projectSettingsActive,
          },
        ]
      : []),
    {
      label: "Join project",
      text: "Join project",
      icon: UserPlusIcon,
      run: onJoin,
    },
    {
      label: "Add project",
      text: "Add project",
      icon: CirclePlusIcon,
      run: onCreate,
    },
  ];
  return (
    <div className="sidebar-bottom">
      {entries.map((entry) => (
        <QuickAction key={entry.label} {...entry} collapsed={collapsed} />
      ))}
    </div>
  );
}
