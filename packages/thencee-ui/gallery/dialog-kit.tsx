// Markup helpers for the Dialogs section. Each renders package classes only, so a frame proves the package
// alone can build the dialog.
import { Check, ChevronDown, CircleAlert, LoaderCircle, X } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";

export type Mode =
  "default" | "error" | "loading" | "long" | "done" | "options";
export type Size = "sm" | "md" | "lg";
export type Status = { kind: "error" | "busy"; text: string } | null;

/** A path or URL split so its last segment, with the slash before it, stays visible. */
export function Path({ value, invalid }: { value: string; invalid?: boolean }) {
  const cut = value.replace(/\/+$/, "").lastIndexOf("/");
  const head = cut > 0 ? value.slice(0, cut) : "";
  const tail = cut > 0 ? value.slice(cut) : value;
  return (
    <span
      className="th-path"
      title={value}
      aria-invalid={invalid || undefined}
      data-one-line
    >
      {head && <span className="th-path__head">{head}</span>}
      <span className="th-path__tail">
        <bdi>{tail}</bdi>
      </span>
    </span>
  );
}

/** A name or id that is easy to check elsewhere: one line, cut at its end. */
export function Mono({ value }: { value: string }) {
  return (
    <span className="th-path th-path--end" title={value} data-one-line>
      <span className="th-path__head">{value}</span>
    </span>
  );
}

export function Button({
  children,
  variant,
  size,
  busy,
  disabled,
  label,
}: {
  children: ReactNode;
  variant?: "primary" | "danger" | "ghost";
  size?: "sm";
  busy?: boolean;
  disabled?: boolean;
  label?: string;
}) {
  const classes = ["th-button"];
  if (variant) classes.push(`th-button--${variant}`);
  if (size) classes.push(`th-button--${size}`);
  return (
    <button
      type="button"
      className={classes.join(" ")}
      aria-busy={busy || undefined}
      aria-label={label}
      disabled={disabled}
    >
      <span className="th-button__content">{children}</span>
      <span className="th-button__spinner" aria-hidden="true">
        <LoaderCircle className="th-spinner" />
      </span>
    </button>
  );
}

/** The reserved line: empty, an error, or what is in progress. */
export function StatusLine({ status }: { status: Status }) {
  if (!status) return <p className="th-dialog__status" role="status" />;
  if (status.kind === "error")
    return (
      <p key="error" className="th-dialog__status" role="alert">
        <CircleAlert aria-hidden="true" />
        <span className="th-dialog__status-text" title={status.text}>
          {status.text}
        </span>
      </p>
    );
  return (
    <p className="th-dialog__status" role="status">
      <span className="th-dialog__status-text">{status.text}</span>
    </p>
  );
}

export function Subject({
  icon,
  name,
  meta,
}: {
  icon: ReactNode;
  name: string;
  meta?: string;
}) {
  return (
    <div className="th-dialog__subject" data-one-line>
      {icon}
      <span className="th-dialog__subject-name" title={name}>
        {name}
      </span>
      {meta && (
        <span className="th-dialog__subject-meta" title={meta}>
          {meta}
        </span>
      )}
    </div>
  );
}

export function Dialog({
  id,
  size = "md",
  title,
  subject,
  description,
  children,
  status,
  aside,
  actions,
}: {
  id: string;
  size?: Size;
  title: string;
  subject?: ReactNode;
  description?: string;
  children?: ReactNode;
  status: Status;
  aside?: ReactNode;
  actions: ReactNode;
}) {
  return (
    <div
      className={`th-dialog${size === "md" ? "" : ` th-dialog--${size}`}`}
      role="dialog"
      aria-modal="true"
      aria-labelledby={id}
      aria-busy={status?.kind === "busy" || undefined}
    >
      <div className="th-dialog__header">
        <div className="th-dialog__titlebar">
          <h4 id={id} className="th-dialog__title" title={title} data-one-line>
            {title}
          </h4>
          <button
            type="button"
            className="th-button th-button--ghost th-button--sm th-button--icon th-dialog__close"
            aria-label="Cancel"
            disabled={status?.kind === "busy"}
          >
            <X aria-hidden="true" />
          </button>
        </div>
      </div>
      {(subject || description || children) && (
        <div className="th-dialog__body">
          {(subject || description) && (
            <div className="th-dialog__intro">
              {subject}
              {description && (
                <p className="th-dialog__description">{description}</p>
              )}
            </div>
          )}
          {children}
        </div>
      )}
      <div className="th-dialog__footer">
        <StatusLine status={status} />
        <div className="th-dialog__actions">
          {aside && <div className="th-dialog__aside">{aside}</div>}
          {actions}
        </div>
      </div>
    </div>
  );
}

/** A labeled radio or checkbox option with a one-line hint. */
export function Choice({
  name,
  title,
  hint,
  checked,
  type = "radio",
  disabled,
  wrap,
  end,
  force,
}: {
  name: string;
  title: string;
  hint?: ReactNode;
  checked?: boolean;
  type?: "radio" | "checkbox";
  disabled?: boolean;
  wrap?: boolean;
  end?: ReactNode;
  force?: string;
}) {
  return (
    <label
      className={`th-choice__item${wrap ? " th-choice__item--wrap" : ""}`}
      data-force={force}
    >
      <input
        className="th-choice__input"
        type={type}
        name={name}
        defaultChecked={checked}
        disabled={disabled}
      />
      <span className="th-choice__text">
        <span className="th-choice__title" title={title} data-one-line>
          {title}
        </span>
        {hint && (
          <span className="th-choice__hint" data-one-line={!wrap || undefined}>
            {hint}
          </span>
        )}
      </span>
      {end && <span className="th-choice__end">{end}</span>}
    </label>
  );
}

/** An on and off setting: its title, the consequence as a hint, and a switch. Put it in th-choice__options. */
export function Setting({
  title,
  hint,
  on,
  disabled,
}: {
  title: string;
  hint?: string;
  on?: boolean;
  disabled?: boolean;
}) {
  return (
    <label className="th-choice__item th-choice__item--wrap">
      <span className="th-choice__text">
        <span className="th-choice__title" title={title} data-one-line>
          {title}
        </span>
        {hint && <span className="th-choice__hint">{hint}</span>}
      </span>
      <button
        type="button"
        role="switch"
        className="th-switch"
        aria-checked={on ? "true" : "false"}
        aria-label={title}
        disabled={disabled}
      >
        <span className="th-switch__thumb" />
      </button>
    </label>
  );
}

/** A labeled group of choices. Every frame gets its own radio name, so frames never share a selection. */
export function ChoiceGroup({
  legend,
  meta,
  type = "radio",
  disabled,
  scroll,
  options,
}: {
  legend: ReactNode;
  meta?: ReactNode;
  type?: "radio" | "checkbox";
  disabled?: boolean;
  scroll?: boolean;
  options: readonly {
    title: string;
    hint?: ReactNode;
    checked?: boolean;
    end?: ReactNode;
  }[];
}) {
  const name = useId();
  return (
    <fieldset className="th-choice" disabled={disabled}>
      <legend className="th-choice__legend">
        {legend}
        {meta && <span className="th-choice__legend-meta">{meta}</span>}
      </legend>
      <div
        className={
          scroll
            ? "th-choice__options th-choice__options--scroll"
            : "th-choice__options"
        }
      >
        {options.map((option) => (
          <Choice key={option.title} name={name} type={type} {...option} />
        ))}
      </div>
    </fieldset>
  );
}

/** A dropdown: the select trigger opens a menu of options, one of them checked. */
export function Select({
  label,
  options,
  initial,
  disabled,
  fit,
}: {
  label: string;
  options: readonly string[];
  initial: string;
  disabled?: boolean;
  fit?: boolean;
}) {
  const [value, setValue] = useState(initial);
  const [open, setOpen] = useState(false);
  const [box, setBox] = useState({ top: 0, left: 0, right: 0, width: 0 });
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const rect = trigger.current?.getBoundingClientRect();
    if (rect)
      setBox({
        top: rect.bottom + 4,
        left: rect.left,
        right:
          (trigger.current?.ownerDocument.documentElement.clientWidth ?? 0) -
          rect.right,
        width: rect.width,
      });
    const selected = menu.current?.querySelector<HTMLElement>(
      '[aria-selected="true"]',
    );
    selected?.focus();
    const close = (event: PointerEvent) => {
      const target = event.target as Node;
      if (menu.current?.contains(target) || trigger.current?.contains(target))
        return;
      setOpen(false);
    };
    const page = trigger.current?.ownerDocument;
    page?.addEventListener("pointerdown", close);
    return () => page?.removeEventListener("pointerdown", close);
  }, [open]);

  const pick = (option: string) => {
    setValue(option);
    setOpen(false);
    trigger.current?.focus();
  };

  const step = (from: HTMLElement, by: number) => {
    const items = [
      ...(menu.current?.querySelectorAll<HTMLElement>('[role="option"]') ?? []),
    ];
    items[(items.indexOf(from) + by + items.length) % items.length]?.focus();
  };

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={fit ? "th-select th-select--fit" : "th-select"}
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        data-state={open ? "open" : "closed"}
        disabled={disabled}
        onClick={() => setOpen(!open)}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown") return;
          event.preventDefault();
          setOpen(true);
        }}
      >
        <span className="th-select__value">
          {options.map((option) => (
            <span key={option} aria-hidden={option !== value || undefined}>
              {option}
            </span>
          ))}
        </span>
        <ChevronDown aria-hidden="true" />
      </button>
      {open && (
        <div
          ref={menu}
          className="th-menu"
          role="listbox"
          aria-label={label}
          style={{
            position: "fixed",
            zIndex: 20,
            top: box.top,
            ...(fit ? { right: box.right } : { left: box.left }),
            minWidth: box.width,
          }}
        >
          {options.map((option) => (
            <div
              key={option}
              className="th-menu__item"
              role="option"
              aria-selected={option === value}
              tabIndex={-1}
              onClick={() => pick(option)}
              onKeyDown={(event) => {
                event.stopPropagation();
                if (event.key === "ArrowDown") step(event.currentTarget, 1);
                else if (event.key === "ArrowUp") step(event.currentTarget, -1);
                else if (event.key === "Enter" || event.key === " ")
                  pick(option);
                else if (event.key === "Escape") {
                  setOpen(false);
                  trigger.current?.focus();
                } else return;
                event.preventDefault();
              }}
            >
              <span className="th-menu__label">{option}</span>
              {option === value && <Check aria-hidden="true" />}
            </div>
          ))}
        </div>
      )}
    </>
  );
}
