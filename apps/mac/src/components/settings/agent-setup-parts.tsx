import {
  ChevronRightIcon,
  CircleCheckIcon,
  CircleIcon,
  CloudIcon,
  LaptopIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "../ui/button.js";
import { Icon } from "../ui/icon.js";
import type { Kind, Provider } from "./agent-registry.js";
import { agentProviders } from "./agent-registry.js";

export function environmentTitle(provider: Provider, kind: Kind) {
  return kind === "local"
    ? "This Mac"
    : provider === "grok"
      ? "Grokbot routine"
      : agentProviders[provider] + " Cloud";
}
export function EnvironmentIcon({ kind }: { kind: Kind }) {
  return <Icon icon={kind === "local" ? LaptopIcon : CloudIcon} />;
}
export function Disclosure({
  title,
  children,
  action,
  initiallyOpen,
}: {
  title: string;
  children: ReactNode;
  action?: ReactNode;
  initiallyOpen?: boolean;
}) {
  return (
    <div className="agent-disclosure">
      <details
        className="th-disclosure"
        open={initiallyOpen || undefined}
        onToggle={({ currentTarget }) => {
          if (currentTarget.open)
            currentTarget.scrollIntoView({ block: "nearest" });
        }}
      >
        <summary className="th-disclosure__summary">
          <span>{title}</span>
          <ChevronRightIcon aria-hidden="true" />
        </summary>
        <div className="th-disclosure__body">{children}</div>
      </details>
      {action}
    </div>
  );
}
export function Foot({
  back,
  next,
  label,
  disabled,
  children,
}: {
  back?: () => void;
  next: () => void;
  label: string;
  disabled?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className="agent-tools">
      {back ? (
        <Button size="sm" onClick={back}>
          Back
        </Button>
      ) : (
        children
      )}
      <Button variant="primary" onClick={next} disabled={disabled}>
        {label}
      </Button>
    </div>
  );
}
export function Notice({ children }: { children: ReactNode }) {
  return (
    <div className="agent-note">
      <span>{children}</span>
    </div>
  );
}
export function CheckRow({
  ok,
  children,
}: {
  ok: boolean;
  children: ReactNode;
}) {
  return (
    <div className="agent-row">
      <Icon
        icon={ok ? CircleCheckIcon : CircleIcon}
        className={ok ? "agent-ok" : ""}
      />
      <div className="agent-label">{children}</div>
    </div>
  );
}
export function toggle<T>(set: T[], value: T) {
  return set.includes(value)
    ? set.filter((item) => item !== value)
    : [...set, value];
}
export function Pick({
  text,
  detail,
  checked,
  radio,
  disabled,
  change,
  children,
}: {
  text: string;
  detail?: string;
  checked: boolean;
  radio?: string;
  disabled?: boolean;
  change: () => void;
  children?: ReactNode;
}) {
  return (
    <label className={detail ? "agent-option" : "agent-check"}>
      <input
        checked={checked}
        type={radio ? "radio" : "checkbox"}
        name={radio}
        disabled={disabled}
        onChange={change}
      />
      {children}
      <span className="agent-label">
        {text}
        {detail && <span>{detail}</span>}
      </span>
    </label>
  );
}
