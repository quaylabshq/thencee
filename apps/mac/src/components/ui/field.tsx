import { TriangleAlertIcon } from "lucide-react";
import { type IconGlyph } from "./icons.js";
import React, { useId } from "react";
import { Icon, type ControlSize } from "./icon.js";

export interface FieldProps {
  label?: string;
  hint?: string;
  error?: string;
  size?: ControlSize;
  icon?: IconGlyph;
  className?: string;
}

export function useFieldIds(
  id?: string,
  describedBy?: string,
  hint?: string,
  error?: string,
) {
  const generated = useId();
  const inputId = id ?? generated;
  return {
    inputId,
    description:
      [
        describedBy,
        error ? `${inputId}-error` : hint ? `${inputId}-hint` : null,
      ]
        .filter(Boolean)
        .join(" ") || undefined,
  };
}

const sizes = { lg: "th-field--lg", md: "th-field--md", sm: "th-field--sm" };
export function Field({
  id,
  label,
  hint,
  error,
  size = "md",
  icon,
  className = "",
  disabled,
  readOnly,
  multiline,
  trailing,
  children,
}: FieldProps & {
  id: string;
  disabled?: boolean;
  readOnly?: boolean;
  multiline?: boolean;
  trailing?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div
      className={`th-field ${sizes[size]} ${className}`}
      data-disabled={disabled || undefined}
      data-readonly={readOnly || undefined}
      data-invalid={!!error || undefined}
    >
      {label && (
        <label className="th-field__label" htmlFor={id}>
          {label}
        </label>
      )}
      <div
        className={`th-field__control${multiline ? " th-field__control--multiline" : ""}${trailing ? " th-field__control--trailing" : ""}`}
      >
        {icon && (
          <Icon
            icon={icon}
            size={size === "lg" ? "md" : size}
            className="th-field__icon"
          />
        )}
        {children}
        {trailing && <span className="th-field__trailing">{trailing}</span>}
      </div>
      {(hint !== undefined || error !== undefined) && (
        <div className="th-field__support">
          <p id={`${id}-error`} className="th-field__error" role="alert">
            {error && (
              <>
                <Icon icon={TriangleAlertIcon} size="sm" />
                <span>{error}</span>
              </>
            )}
          </p>
          {!error && hint && (
            <p id={`${id}-hint`} className="th-field__hint">
              {hint}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
