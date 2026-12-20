import { LoaderCircleIcon } from "lucide-react";
import { Icon } from "./icon.js";

export function ActivityIndicator({ className = "" }: { className?: string }) {
  return (
    <Icon
      icon={LoaderCircleIcon}
      className={`activity-indicator ${className}`.trim()}
    />
  );
}
