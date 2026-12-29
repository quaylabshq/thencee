import { TriangleAlert } from "lucide-react";
import { useId, type ComponentProps, type ReactNode } from "react";

interface FrameProps {
  label?: string;
  /** A hint, or what went wrong when the control is invalid. */
  message?: string;
  small?: boolean;
  /** Draws hover or focus without a pointer. */
  force?: string;
  className?: string;
}

function Frame({
  id,
  label,
  message,
  small,
  className = "",
  control,
  children,
}: FrameProps & {
  id: string;
  control: { disabled?: boolean; readOnly?: boolean; invalid: boolean };
  children: ReactNode;
}) {
  return (
    <div
      className={`th-field ${small ? "th-field--sm" : ""} ${className}`
        .replace(/\s+/g, " ")
        .trim()}
      data-disabled={control.disabled || undefined}
      data-readonly={control.readOnly || undefined}
    >
      {label && (
        <label className="th-field__label" htmlFor={id}>
          {label}
        </label>
      )}
      {children}
      {message !== undefined && (
        <div className="th-field__support">
          {control.invalid ? (
            <p className="th-field__error">
              <TriangleAlert aria-hidden="true" />
              <span>{message}</span>
            </p>
          ) : (
            <p className="th-field__hint">{message}</p>
          )}
        </div>
      )}
    </div>
  );
}

/** A one-line field, with an icon slot and a trailing button when it needs them. */
export function Field({
  label,
  message,
  small,
  force,
  className,
  icon,
  trailing,
  ...input
}: FrameProps & { icon?: ReactNode; trailing?: ReactNode } & Omit<
    ComponentProps<"input">,
    "className"
  >) {
  const id = useId();
  return (
    <Frame
      id={id}
      label={label}
      message={message}
      small={small}
      className={className}
      control={{
        disabled: input.disabled,
        readOnly: input.readOnly,
        invalid: !!input["aria-invalid"],
      }}
    >
      <div
        className={`th-field__control${trailing ? " th-field__control--trailing" : ""}`}
        data-force={force}
      >
        {icon && (
          <span className="th-field__icon" aria-hidden="true">
            {icon}
          </span>
        )}
        <input id={id} className="th-field__input" {...input} />
        {trailing && <span className="th-field__trailing">{trailing}</span>}
      </div>
    </Frame>
  );
}

/** A text area. It scrolls and never resizes. */
export function TextArea({
  label,
  message,
  small,
  force,
  className,
  ...input
}: FrameProps & Omit<ComponentProps<"textarea">, "className">) {
  const id = useId();
  return (
    <Frame
      id={id}
      label={label}
      message={message}
      small={small}
      className={className}
      control={{
        disabled: input.disabled,
        readOnly: input.readOnly,
        invalid: !!input["aria-invalid"],
      }}
    >
      <div
        className="th-field__control th-field__control--multiline"
        data-force={force}
      >
        <textarea
          id={id}
          rows={3}
          className="th-field__input th-field__textarea"
          {...input}
        />
      </div>
    </Frame>
  );
}
