import React from "react";
import "./handoff-review.css";

export const ATTACHMENT_LIMIT = 50;

export interface HandoffAttachment {
  id: string;
  title: string;
  sourceLabel?: string;
  redactionCount?: number;
}

export function RedactionTag({ count }: { count: number }) {
  return (
    <span
      className="browser-handoff-redactions"
      title={`${count} ${count === 1 ? "secret" : "secrets"} redacted`}
    >
      {count} redacted
    </span>
  );
}

export function HandoffAttachments({
  label,
  options,
  selected,
  disabled,
  emptyLabel,
  onToggle,
}: {
  label: string;
  options: HandoffAttachment[];
  selected: ReadonlySet<string>;
  disabled: boolean;
  emptyLabel: string;
  onToggle: (id: string) => void;
}) {
  if (options.length === 0)
    return <p className="browser-handoff-empty">{emptyLabel}</p>;
  const selectionFull = selected.size >= ATTACHMENT_LIMIT;
  return (
    <div className="browser-handoff-list" role="group" aria-label={label}>
      {options.map(({ id, title, sourceLabel, redactionCount = 0 }) => {
        const checked = selected.has(id);
        const rowDisabled = disabled || (!checked && selectionFull);
        return (
          <label
            key={id}
            className="browser-handoff-option"
            data-disabled={(!checked && selectionFull) || undefined}
          >
            <input
              type="checkbox"
              checked={checked}
              disabled={rowDisabled}
              aria-label={[
                title,
                redactionCount > 0 && `${redactionCount} redacted`,
                sourceLabel,
              ]
                .filter(Boolean)
                .join(", ")}
              onChange={() => onToggle(id)}
            />
            <span className="browser-handoff-option-title" title={title}>
              {title}
            </span>
            {redactionCount > 0 && <RedactionTag count={redactionCount} />}
            {sourceLabel && (
              <span className="browser-handoff-source" title={sourceLabel}>
                {sourceLabel}
              </span>
            )}
          </label>
        );
      })}
    </div>
  );
}
