import React from "react";

export type BadgeTone = "neutral" | "info" | "success" | "warning" | "danger";

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  tone?: BadgeTone;
  /** `sm` sits beside a name; `quiet` is for a value that repeats down a list. */
  variant?: "sm" | "quiet";
}

// Written out in full: Tailwind drops the styles of a class name it can't find in the source.
const variants = { sm: "ui-badge--sm", quiet: "ui-badge--quiet" };

/** A short status or fact on one line. It is never a control. */
export function Badge({
  tone = "neutral",
  variant,
  className = "",
  ...props
}: BadgeProps) {
  return (
    <span
      {...props}
      data-tone={tone}
      className={`ui-badge ${variant ? variants[variant] : ""} ${className}`
        .replace(/\s+/g, " ")
        .trim()}
    />
  );
}
