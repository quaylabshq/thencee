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
  /** Which trigger edge the menu lines up with. */
  align?: "start" | "end";
  label: string;
  placeholder?: string;
  icon?: React.ReactNode;
  value: T;
  valueLabel?: string;
  /** An option's own mark, such as an agent logo, shown before its label in the field and the menu. */
  options: {
    value: T;
    label: string;
    disabled?: boolean;
    mark?: React.ReactNode;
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
          className="project-menu permission-select-menu"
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
                className="project-menu-item"
                textValue={option.label}
              >
                {option.mark ? (
                  <span className="permission-select-value">
                    {option.mark}
                    <Select.ItemText>{option.label}</Select.ItemText>
                  </span>
                ) : (
                  <Select.ItemText>{option.label}</Select.ItemText>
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
