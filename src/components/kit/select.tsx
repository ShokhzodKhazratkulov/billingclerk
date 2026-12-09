"use client";

import * as React from "react";
import {
  Select as AntdSelect,
  type RefSelectProps,
} from "antd";

import { cn } from "@/lib/utils";

type SelectRootProps = {
  children?: React.ReactNode;
  /**
   * `undefined` = UNCONTROLLED (this component owns the selection).
   * `null` = CONTROLLED and currently empty — the shape a form must pass for
   * "no selection yet", never `undefined`.
   *
   * A caller that writes `value={state.field || undefined}` silently flips the
   * select to uncontrolled the moment the field is empty, and from then on the
   * merge below reads the STALE internal value: the trigger keeps displaying
   * the last pick after the form has been reset. Passing `null` keeps the
   * select controlled, so clearing the form clears the control.
   */
  value?: string | null;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  disabled?: boolean;
  required?: boolean;
  name?: string;
};

type SelectItemProps = {
  children?: React.ReactNode;
  value: string;
  disabled?: boolean;
  className?: string;
  textValue?: string;
};

type SelectGroupProps = {
  children?: React.ReactNode;
};

type SelectLabelProps = {
  children?: React.ReactNode;
  className?: string;
};

type SelectValueProps = {
  placeholder?: React.ReactNode;
  children?: React.ReactNode;
};

type SelectOption = {
  value?: string;
  label?: React.ReactNode;
  disabled?: boolean;
  className?: string;
  title?: string;
  "aria-label"?: string;
  options?: SelectOption[];
};

type SelectContextValue = {
  value?: string;
  onValueChange: (value: string) => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  disabled: boolean;
  required?: boolean;
  name?: string;
  options: SelectOption[];
};

const SelectContext = React.createContext<SelectContextValue | null>(null);

/**
 * The controlled/uncontrolled merge rule, exported so it can be pinned by test
 * without a DOM.
 *
 * ONLY `undefined` means "this component owns the value". `null` is a
 * controlled EMPTY selection and must NOT fall back to the internal pick —
 * that fallback is what left a reset form still displaying the driver an
 * operator had chosen minutes earlier (D-2026-0825-16).
 */
function resolveSelectValue(
  value: string | null | undefined,
  uncontrolledValue: string | undefined
): string | undefined {
  return value === undefined ? uncontrolledValue : (value ?? undefined);
}

function isElementOfType<P>(
  node: React.ReactNode,
  component: React.ComponentType<P>
): node is React.ReactElement<P> {
  return React.isValidElement<P>(node) && node.type === component;
}

function findFirstElement<P>(
  nodes: React.ReactNode,
  component: React.ComponentType<P>
): React.ReactElement<P> | null {
  let match: React.ReactElement<P> | null = null;

  React.Children.forEach(nodes, (node) => {
    if (match || !React.isValidElement<{ children?: React.ReactNode }>(node)) {
      return;
    }
    if (isElementOfType(node, component)) {
      match = node;
      return;
    }
    match = findFirstElement(node.props.children, component);
  });

  return match;
}

function optionText(node: React.ReactNode): string {
  if (typeof node === "string" || typeof node === "number" || typeof node === "bigint") {
    return String(node);
  }
  if (Array.isArray(node)) return node.map(optionText).join("");
  if (React.isValidElement<{ children?: React.ReactNode; "aria-hidden"?: boolean | "true" | "false" }>(node)) {
    if (node.props["aria-hidden"] === true || node.props["aria-hidden"] === "true") return "";
    return optionText(node.props.children);
  }
  return "";
}

function parseSelectOptions(nodes: React.ReactNode): SelectOption[] {
  const options: SelectOption[] = [];

  React.Children.forEach(nodes, (node) => {
    if (!React.isValidElement<{ children?: React.ReactNode }>(node)) return;

    if (node.type === SelectItem) {
      const item = node as React.ReactElement<SelectItemProps>;
      options.push({
        value: item.props.value,
        label: item.props.children,
        disabled: item.props.disabled,
        className: item.props.className,
        title: item.props.textValue,
        // Ant's virtual options otherwise announce the value (often a DB ID)
        // whenever the visible label is JSX or several interpolated text parts.
        "aria-label": item.props.textValue ?? (optionText(item.props.children).trim() || undefined),
      });
      return;
    }

    if (node.type === SelectGroup) {
      const group = node as React.ReactElement<SelectGroupProps>;
      const label = findFirstElement(group.props.children, SelectLabel);
      options.push({
        label: label?.props.children,
        options: parseSelectOptions(group.props.children),
      });
      return;
    }

    if (node.type === React.Fragment || Array.isArray(node.props.children)) {
      options.push(...parseSelectOptions(node.props.children));
    }
  });

  return options;
}

function useSelectContext(component: string): SelectContextValue {
  const context = React.useContext(SelectContext);
  if (!context) throw new Error(`${component} must be rendered inside <Select>`);
  return context;
}

function Select({
  children,
  value,
  defaultValue,
  onValueChange,
  open,
  defaultOpen = false,
  onOpenChange,
  disabled = false,
  required,
  name,
}: SelectRootProps) {
  const [uncontrolledValue, setUncontrolledValue] = React.useState(defaultValue);
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(defaultOpen);
  const content = findFirstElement(children, SelectContent);
  const options = React.useMemo(
    () => parseSelectOptions(content?.props.children),
    [content?.props.children]
  );

  const mergedValue = resolveSelectValue(value, uncontrolledValue);
  const mergedOpen = open === undefined ? uncontrolledOpen : open;

  const setValue = React.useCallback(
    (nextValue: string) => {
      if (value === undefined) setUncontrolledValue(nextValue);
      onValueChange?.(nextValue);
    },
    [onValueChange, value]
  );

  const setOpen = React.useCallback(
    (nextOpen: boolean) => {
      if (open === undefined) setUncontrolledOpen(nextOpen);
      onOpenChange?.(nextOpen);
    },
    [onOpenChange, open]
  );

  const context = React.useMemo<SelectContextValue>(
    () => ({
      value: mergedValue,
      onValueChange: setValue,
      open: mergedOpen,
      onOpenChange: setOpen,
      disabled,
      required,
      name,
      options,
    }),
    [
      disabled,
      mergedOpen,
      mergedValue,
      name,
      options,
      required,
      setOpen,
      setValue,
    ]
  );

  return (
    <SelectContext.Provider value={context}>
      {children}
      {name && mergedValue !== undefined ? (
        <input
          type="hidden"
          name={name}
          value={mergedValue}
          disabled={disabled}
          readOnly
        />
      ) : null}
    </SelectContext.Provider>
  );
}

type SelectTriggerProps = React.AriaAttributes & {
  children?: React.ReactNode;
  className?: string;
  style?: React.CSSProperties;
  id?: string;
  title?: string;
  tabIndex?: number;
  autoFocus?: boolean;
  disabled?: boolean;
  size?: "sm" | "default";
  onBlur?: React.FocusEventHandler<HTMLElement>;
  onFocus?: React.FocusEventHandler<HTMLElement>;
  onKeyDown?: React.KeyboardEventHandler<HTMLElement>;
};

const SelectTrigger = React.forwardRef<RefSelectProps, SelectTriggerProps>(
  function SelectTrigger(
    {
      children,
      className,
      size = "default",
      disabled,
      "aria-invalid": ariaInvalid,
      ...props
    },
    ref
  ) {
    const context = useSelectContext("SelectTrigger");
    const valueDescriptor = findFirstElement(children, SelectValue);

    return (
      <AntdSelect<string, SelectOption>
        ref={ref}
        data-slot="select-trigger"
        data-size={size}
        className={cn("min-w-32 text-sm", className)}
        size={size === "sm" ? "small" : "medium"}
        value={context.value}
        open={context.open}
        onOpenChange={context.onOpenChange}
        onChange={context.onValueChange}
        disabled={disabled ?? context.disabled}
        options={context.options}
        // A popup intermittently remained stuck in ant-slide-up-leave-active
        // after selection, where rc-portal still owned the next Escape even
        // though the operator had moved on to the parent Drawer. Immediate
        // removal keeps the controlled open state and portal stack identical.
        transitionName=""
        placeholder={valueDescriptor?.props.placeholder}
        status={ariaInvalid === true || ariaInvalid === "true" ? "error" : undefined}
        aria-invalid={ariaInvalid}
        aria-required={context.required || undefined}
        {...props}
      />
    );
  }
);

const SelectValue: React.FC<SelectValueProps> = () => null;

type SelectContentProps = React.HTMLAttributes<HTMLDivElement> & {
  position?: "item-aligned" | "popper";
  side?: "top" | "right" | "bottom" | "left";
  sideOffset?: number;
  align?: "start" | "center" | "end";
  alignOffset?: number;
};

const SelectContent: React.FC<SelectContentProps> = () => null;

const SelectGroup: React.FC<SelectGroupProps> = () => null;

const SelectLabel: React.FC<SelectLabelProps> = () => null;

const SelectItem: React.FC<SelectItemProps> = () => null;

const SelectSeparator: React.FC<React.HTMLAttributes<HTMLDivElement>> = () =>
  null;

const SelectScrollUpButton: React.FC<
  React.HTMLAttributes<HTMLDivElement>
> = () => null;

const SelectScrollDownButton: React.FC<
  React.HTMLAttributes<HTMLDivElement>
> = () => null;

Select.displayName = "Select";
SelectTrigger.displayName = "SelectTrigger";
SelectValue.displayName = "SelectValue";
SelectContent.displayName = "SelectContent";
SelectGroup.displayName = "SelectGroup";
SelectLabel.displayName = "SelectLabel";
SelectItem.displayName = "SelectItem";
SelectSeparator.displayName = "SelectSeparator";
SelectScrollUpButton.displayName = "SelectScrollUpButton";
SelectScrollDownButton.displayName = "SelectScrollDownButton";

export {
  resolveSelectValue,
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectScrollDownButton,
  SelectScrollUpButton,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
};

export type {
  SelectContentProps,
  SelectItemProps,
  SelectRootProps,
  SelectTriggerProps,
  SelectValueProps,
};
