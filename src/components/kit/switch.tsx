"use client";

import * as React from "react";
import { Switch as AntdSwitch } from "antd";

import { cn } from "@/lib/utils";

export interface SwitchProps
  extends Omit<
    React.ButtonHTMLAttributes<HTMLButtonElement>,
    "checked" | "defaultChecked" | "defaultValue" | "onChange" | "value"
  > {
  checked?: boolean;
  defaultChecked?: boolean;
  required?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  /** Also accepts antd's boolean-first event contract during the migration. */
  onChange?: SwitchChangeEventHandler;
  value?: string | number | readonly string[];
}

type SwitchEvent =
  | React.MouseEvent<HTMLButtonElement>
  | React.KeyboardEvent<HTMLButtonElement>;
type SwitchChangeEventHandler = (
  checked: boolean,
  event: SwitchEvent
) => void;

const VISUALLY_HIDDEN_INPUT_STYLE: React.CSSProperties = {
  position: "absolute",
  width: 1,
  height: 1,
  padding: 0,
  margin: -1,
  overflow: "hidden",
  clip: "rect(0, 0, 0, 0)",
  whiteSpace: "nowrap",
  border: 0,
};

/** Ant Switch with the legacy boolean callback and form payload preserved. */
const Switch = React.forwardRef<HTMLButtonElement, SwitchProps>(function Switch(
  {
    className,
    checked: checkedProp,
    defaultChecked = false,
    onCheckedChange,
    onChange,
    onClick,
    disabled,
    name,
    form,
    required,
    value = "on",
    ...props
  },
  ref
) {
  const isControlled = checkedProp !== undefined;
  const [uncontrolledChecked, setUncontrolledChecked] =
    React.useState(defaultChecked);
  const checked = checkedProp ?? uncontrolledChecked;

  const handleChange: SwitchChangeEventHandler = (nextChecked, event) => {
    if (!isControlled) setUncontrolledChecked(nextChecked);
    onCheckedChange?.(nextChecked);
    onChange?.(nextChecked, event);
  };

  const needsFormControl = Boolean(name || form || required);

  return (
    <>
      <AntdSwitch
        ref={ref}
        checked={checked}
        disabled={disabled}
        onChange={handleChange}
        onClick={(_nextChecked, event) => {
          if ("button" in event) onClick?.(event);
        }}
        aria-required={required || undefined}
        data-slot="switch"
        data-state={checked ? "checked" : "unchecked"}
        className={cn(
          "peer focus-visible:border-ring focus-visible:ring-ring focus-visible:ring-[3px] aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive",
          className
        )}
        {...props}
      />
      {needsFormControl ? (
        <input
          type="checkbox"
          tabIndex={-1}
          aria-hidden="true"
          name={name}
          form={form}
          required={required}
          disabled={disabled}
          value={value}
          checked={checked}
          readOnly
          style={VISUALLY_HIDDEN_INPUT_STYLE}
        />
      ) : null}
    </>
  );
});

export { Switch };
