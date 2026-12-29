import {
  FolderIcon,
  FolderOpenIcon,
  LinkIcon,
  UsersIcon,
  RefreshCwIcon,
  DownloadIcon,
  MonitorIcon,
  UserIcon,
  ShieldUserIcon,
  PlugIcon,
  WorkflowIcon,
} from "lucide-react";
import type { Project } from "../../types.js";
import { projectLabel } from "../workspace/project-navigation.js";

export const settingsSections = {
  account: { label: "Profile", icon: UserIcon },
  agents: { label: "My Agents", icon: WorkflowIcon },
  devices: { label: "Devices", icon: MonitorIcon },
  projects: { label: "Projects", icon: FolderIcon },
  handoffs: { label: "Handoff links", icon: LinkIcon },
  updates: { label: "Updates", icon: DownloadIcon },
  connections: { label: "Connections", icon: PlugIcon },
  sync: { label: "Sync & startup", icon: RefreshCwIcon },
  general: { label: "General", icon: FolderIcon },
  members: { label: "Team", icon: UsersIcon },
  permissions: { label: "Permissions", icon: ShieldUserIcon },
  folder: { label: "Folders", icon: FolderOpenIcon },
  sharing: { label: "Sharing", icon: UsersIcon },
} as const;
export type SettingsSection = keyof typeof settingsSections;
const groups = {
  Account: ["account", "devices", "agents", "projects", "handoffs"],
  "This Mac": ["sync", "connections", "updates"],
  Project: ["general", "members", "folder", "permissions"],
} as const;
export const isProjectSection = (section: SettingsSection) =>
  (groups.Project as readonly SettingsSection[]).includes(
    section === "sharing" ? "general" : section,
  );
export function SettingsNavigation({
  agentsEnabled,
  projects,
  projectId,
  section,
  onSection,
}: {
  agentsEnabled?: boolean;
  projects: Project[];
  projectId: string;
  section: SettingsSection;
  onSection: (section: SettingsSection) => void;
}) {
  const selected = projects.find((project) => project.id === projectId);
  const projectName = selected ? projectLabel(selected) : null;
  return (
    <nav className="settings-navigation" aria-label="Settings sections">
      {Object.entries(groups)
        .filter(
          ([group]) => (group === "Project") === isProjectSection(section),
        )
        .map(([group, sections]) => (
          <div
            className="settings-nav-group"
            role="group"
            aria-label={
              group === "Project" && projectName
                ? `Project settings for ${projectName}`
                : group
            }
            key={group}
          >
            <p
              className="settings-nav-label"
              title={
                group === "Project" ? (projectName ?? undefined) : undefined
              }
            >
              {group === "Project" ? (projectName ?? group) : group}
            </p>
            {sections.map((id) => {
              if (id === "agents" && !agentsEnabled) return null;
              const { label, icon: Icon } = settingsSections[id];
              return (
                <button
                  key={id}
                  type="button"
                  aria-current={section === id ? "page" : undefined}
                  disabled={group === "Project" && !selected}
                  onClick={() => onSection(id)}
                >
                  <Icon size={16} aria-hidden="true" />
                  <span>{label}</span>
                </button>
              );
            })}
          </div>
        ))}
    </nav>
  );
}
