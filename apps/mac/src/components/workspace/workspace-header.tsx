import { PanelLeftIcon } from "lucide-react";
import React from "react";
import { Button } from "../ui/button.js";
import { WindowControlsAnchor } from "../ui/desktop-window.js";

export interface WorkspaceHeaderProps {
  title: string;
  collapsed: boolean;
  onToggle: (instant: boolean) => void;
  /** What the panel button opens and closes. Defaults to the app sidebar. */
  panel?: string;
  /** A line under the header and no visible title, for pages whose own panel carries the title. */
  divider?: boolean;
  status?: React.ReactNode;
  navigation?: React.ReactNode;
  leading?: React.ReactNode;
  untitled?: boolean;
}

export function WorkspaceHeader({
  title,
  collapsed,
  onToggle,
  panel = "sidebar",
  divider,
  status,
  navigation,
  leading,
  untitled,
}: WorkspaceHeaderProps) {
  return (
    <header
      className={`workspace-header${leading ? " workspace-header--detail" : ""}`}
      data-collapsed={collapsed}
      data-divider={divider || undefined}
      data-tauri-drag-region
    >
      <div className="workspace-heading" data-tauri-drag-region>
        <Button
          className="ui-icon-button sidebar-toggle"
          aria-label={`${collapsed ? "Expand" : "Collapse"} ${panel}`}
          title={`${collapsed ? "Expand" : "Collapse"} ${panel}`}
          aria-expanded={!collapsed}
          onClick={(event) => onToggle(event.detail === 0)}
          variant="tertiary"
          size="sm"
        >
          <PanelLeftIcon size={16} aria-hidden="true" />
        </Button>
        {leading}
        {!untitled && (
          <h1
            data-tauri-drag-region
            className={leading || divider ? "sr-only" : undefined}
          >
            {title}
          </h1>
        )}
        {divider && <div id="canvas-heading-slot" className="canvas-heading-slot" />}
      </div>
      <div className="workspace-header-actions" data-tauri-drag-region>
        {divider && <div id="canvas-actions-slot" className="canvas-actions-slot" />}
        {navigation}
        {status}
        <WindowControlsAnchor />
      </div>
    </header>
  );
}
