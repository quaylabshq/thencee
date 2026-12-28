import React from "react";

export type BadgeTone = "neutral" | "info" | "success" | "warning" | "danger";

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  tone?: BadgeTone;
  variant?: "sm" | "quiet";
}

const variants = { sm: "ui-badge--sm", quiet: "ui-badge--quiet" };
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
