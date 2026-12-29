import { useEffect, useRef, useState } from "react";
import { ArrowUpRightIcon } from "lucide-react";
import { invoke } from "../platform/product-command.js";
import { Button } from "../ui/button.js";
import { Icon } from "../ui/icon.js";
import type { Directory } from "./agent-registry.js";
import type { HostedConnections } from "./settings-hosted-connections.js";

const listFormat = new Intl.ListFormat("en", { type: "conjunction" });

export function CoordinatorPermissions({
  directory,
  connectionId,
  dataTypes,
  projects,
  paused,
}: {
  directory: Directory;
  connectionId: string;
  dataTypes: string[];
  projects: string[];
  paused: boolean;
}) {
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState(false);
  const active = useRef(true);
  const refresh = directory.refresh;
  useEffect(() => {
    active.current = true;
    const update = () => void refresh();
    window.addEventListener("focus", update);
    return () => {
      active.current = false;
      window.removeEventListener("focus", update);
    };
  }, [refresh]);

  const permissions = new Set(dataTypes);
  if (!permissions.has("inbox") || !permissions.has("manage_inbox"))
    return null;
  const reads = [
    ...(permissions.has("context")
      ? ["memories", "plans", "instructions"]
      : []),
    ...(permissions.has("sessions") ? ["sessions"] : []),
    ...(permissions.has("skills") ? ["skills"] : []),
  ];
  const enabled = reads.length > 0;
  const updates = permissions.has("update_memories")
    ? "Can create and edit Team memories and update plans."
    : permissions.has("propose_updates")
      ? "Can create Team memories and update plans."
      : "Updates are off.";

  async function manage() {
    setError(false);
    setOpening(true);
    try {
      const { accountId: user, serviceOrigin: service } = directory.account;
      const listed = await invoke<HostedConnections>("settings_command", {
        action: "hosted-connections",
        context: { user, service },
      });
      if (!active.current) return;
      if (
        !listed.hostedMcp ||
        !listed.manageUrl ||
        !listed.connections.some(
          (item) => item.id === connectionId && !item.expired,
        )
      )
        throw new Error();
      const url = new URL(listed.manageUrl);
      if (url.pathname !== "/connections") throw new Error();
      url.searchParams.set("agentAccess", connectionId);
      await invoke("open_web_link", { url: url.href });
    } catch {
      setError(true);
    } finally {
      setOpening(false);
    }
  }

  return (
    <>
      <div className="agent-row">
        <span className="agent-label">Role</span>
        <strong>Coordinator</strong>
      </div>
      <div className="agent-row">
        <span className="agent-label">Projects</span>
        <strong>{projects.join(", ")}</strong>
      </div>
      <div className="agent-inset">
        <div className="agent-row">
          <strong className="agent-label">Project context</strong>
          <span>{enabled ? (paused ? "Paused" : "On") : "Off"}</span>
        </div>
        <p>
          {enabled
            ? `Read ${listFormat.format(reads)}. ${updates}`
            : "This connection currently has Inbox access only. Keep your routine and current assignments."}
        </p>
        <Button
          className="agent-permissions"
          disabled={opening}
          onClick={() => void manage()}
        >
          {enabled ? "Manage permissions" : "Enable project context"}
          <Icon icon={ArrowUpRightIcon} size="sm" />
        </Button>
        {error && (
          <p role="alert">
            Couldn’t open permissions. Refresh status and try again.
          </p>
        )}
      </div>
      <p>Review access on Thencee before granting it.</p>
    </>
  );
}
