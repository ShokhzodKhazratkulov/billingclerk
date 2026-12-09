"use client";

import * as React from "react";
import {
  Checkbox as AntdCheckbox,
  type CheckboxChangeEvent as AntdCheckboxChangeEvent,
  type CheckboxProps as AntdCheckboxProps,
} from "antd";

import { cn } from "@/lib/utils";

type CheckboxRef = React.ComponentRef<typeof AntdCheckbox>;

export type CheckedState = boolean | "indeterminate";

/** The legacy event surface retained for existing callback consumers. */
export interface CheckboxChangeEvent {
  target: { checked: boolean };
  nativeEvent: MouseEvent;
  preventDefault: () => void;
  stopPropagation: () => void;
}

export interface CheckboxProps
  extends Omit<
      AntdCheckboxProps,
      "checked" | "defaultChecked" | "indeterminate" | "onChange" | "value"
    >,
    React.AriaAttributes {
  checked?: CheckedState;
  defaultChecked?: CheckedState;
  /** Ant-compatible separate indeterminate channel, in addition to Radix's. */
  indeterminate?: boolean;
  onCheckedChange?: (checked: CheckedState) => void;
  onChange?: (event: CheckboxChangeEvent) => void;
  /** Native form-owner passthrough retained from the former button adapter. */
  form?: string;
  value?: string | number | readonly string[];
  [key: `data-${string}`]: string | number | boolean | undefined;
}

/** Ant Checkbox with the legacy tri-state and boolean callback contracts. */
const Checkbox = React.forwardRef<CheckboxRef, CheckboxProps>(function Checkbox(
  {
    className,
    checked: checkedProp,
    defaultChecked = false,
    indeterminate = false,
    onCheckedChange,
    onChange,
    disabled,
    form,
    value = "on",
    ...props
  },
  ref
) {
  const isControlled = checkedProp !== undefined;
  const [uncontrolledChecked, setUncontrolledChecked] =
    React.useState<CheckedState>(defaultChecked);
  const checked = indeterminate
    ? "indeterminate"
    : (checkedProp ?? uncontrolledChecked);
  const dataState =
    checked === "indeterminate"
      ? "indeterminate"
      : checked
        ? "checked"
        : "unchecked";

  const handleChange = (event: AntdCheckboxChangeEvent) => {
    // A legacy onClick handler may cancel activation. Keep the adapter
    // controlled so Ant cannot visually toggle behind that cancellation.
    if (disabled || event.nativeEvent.defaultPrevented) return;

    const nextChecked = event.target.checked;
    if (!isControlled) setUncontrolledChecked(nextChecked);
    onCheckedChange?.(nextChecked);
    onChange?.(event);
  };

  const nativeFormProps: React.InputHTMLAttributes<HTMLInputElement> = form
    ? { form }
    : {};
  const nativeStateProps: React.InputHTMLAttributes<HTMLInputElement> & {
    "data-slot": string;
    "data-state": string;
  } = {
    role: "checkbox",
    "aria-checked": checked === "indeterminate" ? "mixed" : checked,
    "data-slot": "checkbox",
    "data-state": dataState,
  };

  return (
    <AntdCheckbox
      {...props}
      {...nativeFormProps}
      {...nativeStateProps}
      ref={ref}
      checked={checked === true}
      indeterminate={checked === "indeterminate"}
      disabled={disabled}
      value={value}
      onChange={handleChange}
      className={cn(
        "peer focus-within:outline-none focus-within:ring-ring focus-within:ring-[3px] aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40",
        className
      )}
    />
  );
});

export { Checkbox };
export type { CheckboxRef };
