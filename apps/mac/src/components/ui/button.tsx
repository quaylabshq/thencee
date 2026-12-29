import React, { forwardRef } from "react";
import type { ControlSize } from "./icon.js";

export type ButtonVariant = "primary" | "secondary" | "tertiary";

const variants = {
  primary: "th-button--primary",
  secondary: "",
  tertiary: "th-button--ghost",
};
const sizes = { lg: "th-button--lg", md: "", sm: "th-button--sm" };

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ControlSize;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  function Button(
    {
      variant = "secondary",
      size = "md",
      type = "button",
      className = "",
      ...props
    },
    ref,
  ) {
    return (
      <button
        {...props}
        ref={ref}
        type={type}
        className={`th-button ${variants[variant]} ${sizes[size]} ${className}`
          .replace(/\s+/g, " ")
          .trim()}
      />
    );
  },
);
