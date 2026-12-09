"use client";

import * as React from "react";
import {
  Radio as AntdRadio,
  type RadioChangeEvent,
  type RadioProps as AntdRadioProps,
} from "antd";

import { cn } from "@/lib/utils";

interface RadioCompatibilityContextValue {
  disabled: boolean;
  required: boolean;
  value: string | null;
}

const RadioCompatibilityContext =
  React.createContext<RadioCompatibilityContextValue | null>(null);

export interface RadioGroupProps
  extends Omit<
    React.HTMLAttributes<HTMLDivElement>,
    "defaultValue" | "onChange"
  > {
  name?: string;
  required?: boolean;
  disabled?: boolean;
  dir?: "ltr" | "rtl";
  orientation?: "horizontal" | "vertical";
  /** Retained for source compatibility; native radio arrow navigation loops. */
  loop?: boolean;
  defaultValue?: string;
  value?: string | null;
  onValueChange?: (value: string) => void;
  onChange?: (event: RadioChangeEvent) => void;
}

const RadioGroup = React.forwardRef<HTMLDivElement, RadioGroupProps>(
  function RadioGroup(
    {
      className,
      name,
      required = false,
      disabled = false,
      dir,
      orientation,
      loop,
      defaultValue,
      value: valueProp,
      onValueChange,
      onChange,
      style,
      ...props
    },
    ref
  ) {
    const isControlled = valueProp !== undefined;
    const [uncontrolledValue, setUncontrolledValue] = React.useState<
      string | null
    >(defaultValue ?? null);
    const value = valueProp !== undefined ? valueProp : uncontrolledValue;

    const handleChange = (event: RadioChangeEvent) => {
      const nextValue = String(event.target.value);
      if (!isControlled) setUncontrolledValue(nextValue);
      onValueChange?.(nextValue);
      onChange?.(event);
    };

    const compatibilityValue = React.useMemo(
      () => ({ disabled, required, value }),
      [disabled, required, value]
    );

    return (
      <RadioCompatibilityContext.Provider value={compatibilityValue}>
        <AntdRadio.Group
          ref={ref}
          name={name}
          disabled={disabled}
          value={value}
          orientation={orientation}
          onChange={handleChange}
          data-slot="radio-group"
          data-loop={loop}
          className={cn("grid gap-2", className)}
          style={{ direction: dir, ...style }}
          {...props}
        />
      </RadioCompatibilityContext.Provider>
    );
  }
);

export interface RadioGroupItemProps
  extends Omit<AntdRadioProps, "value">,
    React.AriaAttributes {
  value: string;
  [key: `data-${string}`]: string | undefined;
}

function RadioGroupItem({
  className,
  value,
  disabled,
  required,
  ...props
}: RadioGroupItemProps) {
  const group = React.useContext(RadioCompatibilityContext);
  const isChecked = group?.value === value;

  return (
    <AntdRadio
      value={value}
      disabled={disabled ?? group?.disabled}
      required={required ?? group?.required}
      data-slot="radio-group-item"
      data-state={isChecked ? "checked" : "unchecked"}
      className={cn(
        "shrink-0 focus-within:outline-none focus-within:ring-ring focus-within:ring-[3px]",
        className
      )}
      {...props}
    />
  );
}

export { RadioGroup, RadioGroupItem };
