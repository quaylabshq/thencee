import { TerminalIcon, UsersIcon } from "lucide-react";
import React from "react";
import type { ResourceSource, SnapshotSource } from "../../types.js";

export const sourceName = (source: ResourceSource) =>
  ({
    codex: "Codex",
    claude: "Claude",
    pi: "Pi",
    opencode: "OpenCode",
    antigravity: "Antigravity",
    shared: "Shared",
  })[source];

export const isSnapshotSource = (
  source: ResourceSource,
): source is SnapshotSource =>
  source === "pi" || source === "opencode" || source === "antigravity";

export const readsToolCalls = (source: ResourceSource) =>
  source !== "opencode" && source !== "antigravity";

export function SourceIcon({ source }: { source: ResourceSource }) {
  return source === "shared" ? (
    <UsersIcon size={14} aria-hidden="true" />
  ) : isSnapshotSource(source) ? (
    <TerminalIcon size={16} aria-hidden="true" />
  ) : (
    <img
      src={`${import.meta.env.BASE_URL}source-icons/${source}.svg`}
      width={16}
      height={16}
      alt=""
      aria-hidden="true"
      draggable={false}
    />
  );
}

export function SourceLabel({ source }: { source: ResourceSource }) {
  return (
    <span className="source-label">
      <SourceIcon source={source} />
      <span>{sourceName(source)}</span>
    </span>
  );
}
