import {
  ArrowLeftIcon,
  ArrowRightIcon,
  CheckIcon,
  CircleCheckIcon,
  CircleIcon,
  CloudIcon,
  LaptopIcon,
  ShieldCheckIcon,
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
export function Steps({
  coordinator,
  step,
}: {
  coordinator: boolean;
  step: number;
}) {
  const names = coordinator
    ? ["Prompt", "Access", "Trigger", "Test"]
    : ["Where", "Connect", "Access", "Test"];
  return (
    <ol className="agent-steps" aria-label="Setup steps">
      {names.map((name, i) => (
        <li
          key={name}
          aria-current={i === step ? "step" : undefined}
          data-complete={i < step}
        >
          <span>{i < step ? <Icon icon={CheckIcon} size="sm" /> : i + 1}</span>
          {name}
        </li>
      ))}
    </ol>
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
        <Button className="agent-quiet" onClick={back}>
          <Icon icon={ArrowLeftIcon} size="sm" />
          Back
        </Button>
      ) : (
        children
      )}
      <Button variant="primary" onClick={next} disabled={disabled}>
        {label}
        <Icon icon={ArrowRightIcon} size="sm" />
      </Button>
    </div>
  );
}
export function Notice({ children }: { children: ReactNode }) {
  return (
    <div className="agent-note">
      <Icon icon={ShieldCheckIcon} size="sm" />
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
