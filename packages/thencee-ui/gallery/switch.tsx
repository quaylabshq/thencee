import type { InputHTMLAttributes } from "react";

/** The switch's markup: a native checkbox over the drawn track. */
export function Switch(props: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <span className="th-switch">
      <input
        {...props}
        type="checkbox"
        role="switch"
        className="th-switch__input"
      />
      <span className="th-switch__track" aria-hidden="true">
        <span className="th-switch__thumb" />
      </span>
    </span>
  );
}
