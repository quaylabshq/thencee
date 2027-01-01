import { CheckIcon, ChevronDownIcon } from "lucide-react";
import React, { useId } from "react";
import * as Select from "@radix-ui/react-select";

export function PermissionSelect<T extends string>({
  label,
  value,
  valueLabel,
  options,
  disabled,
  required,
  onChange,
  placeholder,
  icon,
  align = "end",
}: {
  align?: "start" | "end";
  label: string;
  placeholder?: string;
  icon?: React.ReactNode;
  value: T;
  valueLabel?: string;
  options: {
    value: T;
    label: string;
    disabled?: boolean;
    mark?: React.ReactNode;
    danger?: boolean;
  }[];
  disabled?: boolean;
  required?: boolean;
  onChange: (value: T) => void;
}) {
  const id = useId();
  const mark = options.find((option) => option.value === value)?.mark;
  const shown = (
    <Select.Value placeholder={placeholder}>{valueLabel}</Select.Value>
  );
  return (
    <Select.Root
      value={value}
      disabled={disabled}
      required={required}
      onValueChange={(value) => onChange(value as T)}
    >
      <Select.Trigger
        id={id}
        tabIndex={disabled ? undefined : 0}
        className="permission-select-trigger"
        aria-label={label}
        aria-required={required || undefined}
      >
        {mark ? (
          <span className="permission-select-value">
            {mark}
            {shown}
          </span>
        ) : (
          shown
        )}
        <Select.Icon asChild>
          {icon ?? <ChevronDownIcon size={14} />}
        </Select.Icon>
      </Select.Trigger>
      <Select.Portal>
        <Select.Content
          className="th-menu permission-select-menu"
          position="popper"
          align={align}
          sideOffset={6}
          collisionPadding={12}
        >
          <Select.Viewport className="p-1">
            {options.map((option) => (
              <Select.Item
                key={option.value}
                value={option.value}
                disabled={option.disabled}
                className="th-menu__item"
                data-danger={option.danger || undefined}
                textValue={option.label}
              >
                {option.mark ? (
                  <span className="th-menu__label permission-select-value">
                    {option.mark}
                    <Select.ItemText>{option.label}</Select.ItemText>
                  </span>
                ) : (
                  <span className="th-menu__label">
                    <Select.ItemText>{option.label}</Select.ItemText>
                  </span>
                )}
                <Select.ItemIndicator>
                  <CheckIcon size={14} />
                </Select.ItemIndicator>
              </Select.Item>
            ))}
          </Select.Viewport>
        </Select.Content>
      </Select.Portal>
    </Select.Root>
  );
}
