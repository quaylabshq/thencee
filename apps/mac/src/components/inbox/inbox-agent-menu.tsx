import { UserIcon, UserMinusIcon } from "lucide-react";
import { Icon } from "../ui/icon.js";
import { ItemMenuButton } from "../ui/item-menu.js";
import { InboxAgentIcon, InboxDestinationIcon } from "./inbox-icons.js";
import type { InboxAssignableAgent } from "./use-inbox.js";

export function InboxAgentMenu({
  agents,
  disabled,
  onAssign,
  onClaim,
}: {
  agents: InboxAssignableAgent[];
  disabled: boolean;
  onAssign: (agentConnectionId: string) => void;
  onClaim?: () => void;
}) {
  const showRoles = !!onClaim || agents.some((agent) => agent.coordinator);
  return (
    <ItemMenuButton
      label="Assign to agent"
      contentClassName="inbox-agent-menu"
      disabled={disabled}
      actions={[
        ...(onClaim
          ? [
              {
                id: "claim",
                label: "Assign to me",
                icon: UserIcon,
                restoreFocus: false,
                onSelect: onClaim,
              },
            ]
          : []),
        ...agents.map(({ id, name, coordinator }) => ({
          id,
          label: showRoles
            ? name + (coordinator ? " · Orchestrator" : " · Messaging only")
            : name,
          icon: InboxAgentIcon,
          restoreFocus: false,
          onSelect: () => onAssign(id),
        })),
      ]}
    >
      {onClaim ? "Assign" : "Assign to agent"}{" "}
      <Icon icon={InboxDestinationIcon} size="sm" />
    </ItemMenuButton>
  );
}

export function InboxAssigneeMenu({
  name,
  disabled,
  onRelease,
}: {
  name: string;
  disabled: boolean;
  onRelease: () => void;
}) {
  return (
    <ItemMenuButton
      label={"Assigned to " + name}
      disabled={disabled}
      actions={[
        {
          id: "release",
          label: "Unassign",
          icon: UserMinusIcon,
          restoreFocus: false,
          onSelect: onRelease,
        },
      ]}
    >
      <bdi>{name}</bdi> <Icon icon={InboxDestinationIcon} size="sm" />
    </ItemMenuButton>
  );
}
