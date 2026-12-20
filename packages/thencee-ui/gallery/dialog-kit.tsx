// Markup helpers for the Dialogs section. Each renders package classes only, so a frame proves the package
// alone can build the dialog.
import { Check, ChevronDown, CircleAlert, LoaderCircle, X } from "lucide-react";
import {
  type ComponentProps,
  type ComponentType,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";

export type Mode =
  "default" | "error" | "loading" | "long" | "done" | "options";
type Icon = ComponentType<{ "aria-hidden": "true" }>;

/** A path or URL split so its last segment, with the slash before it, stays visible. */
export function Path({ value, invalid }: { value: string; invalid?: boolean }) {
  const cut = value.replace(/\/+$/, "").lastIndexOf("/");
  return (
    <span
      className="th-path"
      title={value}
      aria-invalid={invalid || undefined}
      data-one-line
    >
      {cut > 0 && <span className="th-path__head">{value.slice(0, cut)}</span>}
      <span className="th-path__tail">
        <bdi>{cut > 0 ? value.slice(cut) : value}</bdi>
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
}: {
  children: ReactNode;
  variant?: "primary";
  size?: "sm";
  busy?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      className={`th-button${variant ? ` th-button--${variant}` : ""}${size ? ` th-button--${size}` : ""}`}
      aria-busy={busy || undefined}
      disabled={disabled}
    >
      <span className="th-button__content">{children}</span>
      <span className="th-button__spinner" aria-hidden="true">
        <LoaderCircle className="th-spinner" />
      </span>
    </button>
  );
}

/** One fact in a th-dl: a muted term and its value. */
export function Fact({
  term,
  children,
}: {
  term: string;
  children: ReactNode;
}) {
  return (
    <div>
      <dt className="th-dl__term">{term}</dt>
      <dd className="th-dl__value">{children}</dd>
    </div>
  );
}

/** A labeled text input, with an icon slot and a message when it needs them. */
export function Field({
  label,
  icon: Glyph,
  message,
  ...input
}: { label: string; icon?: Icon; message?: string } & ComponentProps<"input">) {
  const id = useId();
  return (
    <div className="th-field">
      <label className="th-field__label" htmlFor={id}>
        {label}
      </label>
      {Glyph ? (
        <span className="th-input">
          <Glyph aria-hidden="true" />
          <input id={id} className="th-input__control" {...input} />
        </span>
      ) : (
        <input id={id} className="th-input" {...input} />
      )}
      {message && (
        <span className="th-field__message" data-one-line>
          {message}
        </span>
      )}
    </div>
  );
}

/** The whole dialog. The mode picks the status: nothing, the error, or what is in progress. */
export function Dialog({
  mode,
  small,
  title,
  icon: Glyph,
  subject,
  meta,
  description,
  children,
  error,
  progress,
  secondary,
  primary,
}: {
  mode: Mode;
  small?: boolean;
  title: string;
  icon?: Icon;
  subject?: string;
  meta?: string;
  description?: string;
  children?: ReactNode;
  error: string;
  progress: string;
  secondary?: string;
  primary: ReactNode;
}) {
  const id = useId();
  const busy = mode === "loading";
  return (
    <div
      className={small ? "th-dialog th-dialog--sm" : "th-dialog"}
      role="dialog"
      aria-modal="true"
      aria-labelledby={id}
      aria-busy={busy || undefined}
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
            disabled={busy}
          >
            <X aria-hidden="true" />
          </button>
        </div>
      </div>
      {(subject || description || children) && (
        <div className="th-dialog__body">
          {(subject || description) && (
            <div className="th-dialog__intro">
              {subject && (
                <div className="th-dialog__subject" data-one-line>
                  {Glyph && <Glyph aria-hidden="true" />}
                  <span className="th-dialog__subject-name" title={subject}>
                    {subject}
                  </span>
                  {meta && (
                    <span className="th-dialog__subject-meta" title={meta}>
                      {meta}
                    </span>
                  )}
                </div>
              )}
              {description && (
                <p className="th-dialog__description">{description}</p>
              )}
            </div>
          )}
          {children}
        </div>
      )}
      <div className="th-dialog__footer">
        {mode === "error" ? (
          <p key="error" className="th-dialog__status" role="alert">
            <CircleAlert aria-hidden="true" />
            <span className="th-dialog__status-text" title={error}>
              {error}
            </span>
          </p>
        ) : (
          <p className="th-dialog__status" role="status">
            {busy && <span className="th-dialog__status-text">{progress}</span>}
          </p>
        )}
        <div className="th-dialog__actions">
          {secondary && <Button disabled={busy}>{secondary}</Button>}
          <Button variant="primary" busy={busy}>
            {primary}
          </Button>
        </div>
      </div>
    </div>
  );
}

type Option = { title: string; hint?: ReactNode; checked?: boolean };

/** A labeled radio or checkbox option with a one-line hint. */
export function Choice({
  name,
  title,
  hint,
  checked,
  type = "radio",
  force,
}: Option & { name: string; type?: "radio" | "checkbox"; force?: string }) {
  return (
    <label className="th-choice__item" data-force={force}>
      <input
        className="th-choice__input"
        type={type}
        name={name}
        defaultChecked={checked}
      />
      <span className="th-choice__text">
        <span className="th-choice__title" title={title} data-one-line>
          {title}
        </span>
        {hint && (
          <span className="th-choice__hint" data-one-line>
            {hint}
          </span>
        )}
      </span>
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
  hint: string;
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

/** A labeled group: its legend, then a list of choices, or whatever else the group holds. */
export function Group({
  legend,
  meta,
  type,
  disabled,
  scroll,
  options,
  children,
}: {
  legend: ReactNode;
  meta?: string;
  type?: "radio" | "checkbox";
  disabled?: boolean;
  scroll?: boolean;
  options?: readonly Option[];
  children?: ReactNode;
}) {
  const name = useId();
  return (
    <fieldset className="th-choice" disabled={disabled}>
      <legend className="th-choice__legend">
        {legend}
        {meta && <span className="th-choice__legend-meta">{meta}</span>}
      </legend>
      {options && (
        <div
          className={`th-choice__options${scroll ? " th-choice__options--scroll" : ""}`}
        >
          {options.map((option) => (
            <Choice key={option.title} name={name} type={type} {...option} />
          ))}
        </div>
      )}
      {children}
    </fieldset>
  );
}

/** A dropdown: the select trigger opens a menu of options, one of them checked. */
export function Select({
  label,
  options,
  initial,
  disabled,
}: {
  label: string;
  options: readonly string[];
  initial: string;
  disabled?: boolean;
}) {
  const [value, setValue] = useState(initial);
  const [open, setOpen] = useState(false);
  const [box, setBox] = useState({ top: 0, right: 0, minWidth: 0 });
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const button = trigger.current;
    if (!open || !button) return;
    const page = button.ownerDocument;
    const rect = button.getBoundingClientRect();
    setBox({
      top: rect.bottom + 4,
      right: page.documentElement.clientWidth - rect.right,
      minWidth: rect.width,
    });
    menu.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
    const close = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!menu.current?.contains(target) && !button.contains(target))
        setOpen(false);
    };
    page.addEventListener("pointerdown", close);
    return () => page.removeEventListener("pointerdown", close);
  }, [open]);

  const close = (picked = value) => {
    setValue(picked);
    setOpen(false);
    trigger.current?.focus();
  };
  const step = (from: Element, by: number) => {
    const items = [...(from.parentElement?.children ?? [])] as HTMLElement[];
    items[
      (items.indexOf(from as HTMLElement) + by + items.length) % items.length
    ]?.focus();
  };

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="th-select th-select--fit"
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
          style={{ position: "fixed", zIndex: 20, ...box }}
        >
          {options.map((option) => (
            <div
              key={option}
              className="th-menu__item"
              role="option"
              aria-selected={option === value}
              tabIndex={-1}
              onClick={() => close(option)}
              onKeyDown={(event) => {
                event.stopPropagation();
                if (event.key === "ArrowDown") step(event.currentTarget, 1);
                else if (event.key === "ArrowUp") step(event.currentTarget, -1);
                else if (event.key === "Enter" || event.key === " ")
                  close(option);
                else if (event.key === "Escape") close();
                else return;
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
