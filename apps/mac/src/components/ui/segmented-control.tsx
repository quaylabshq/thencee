import React from "react";

export interface SegmentedOption<T extends string> {
  value: T;
  label: React.ReactNode;
  disabled?: boolean;
  title?: string;
}

export function SegmentedItem(
  props: React.ButtonHTMLAttributes<HTMLButtonElement>,
) {
  return <button {...props} type="button" className="th-segmented__item" />;
}

export function SegmentedControl<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled = false,
  className = "",
}: {
  label: string;
  value: T;
  options: SegmentedOption<T>[];
  onChange: (value: T) => void;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <div
      className={`th-segmented ${className}`.trim()}
      role="group"
      aria-label={label}
    >
      {options.map((option) => (
        <SegmentedItem
          key={option.value}
          aria-pressed={value === option.value}
          disabled={disabled || option.disabled}
          title={option.title}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </SegmentedItem>
      ))}
    </div>
  );
}
