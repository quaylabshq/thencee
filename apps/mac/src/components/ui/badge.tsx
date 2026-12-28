import React from "react";

export type BadgeTone = "neutral" | "info" | "success" | "warning" | "danger";

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  tone?: BadgeTone;
  variant?: "sm" | "quiet";
}

const variants = { sm: "th-badge--sm", quiet: "th-badge--quiet" };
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
      className={`th-badge ${variant ? variants[variant] : ""} ${className}`
        .replace(/\s+/g, " ")
        .trim()}
    />
  );
}
