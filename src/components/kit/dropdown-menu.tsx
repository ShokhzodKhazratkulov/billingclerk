"use client";

import * as React from "react";
import { Circle } from "@/components/kit/icons";
import {
  Dropdown as AntdDropdown,
  type MenuProps as AntdMenuProps,
} from "antd";

import { cn } from "@/lib/utils";

type DropdownMenuRootProps = {
  children?: React.ReactNode;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  modal?: boolean;
  dir?: "ltr" | "rtl";
};

type DropdownMenuTriggerProps = React.ButtonHTMLAttributes<HTMLButtonElement> & {
  asChild?: boolean;
};

type DropdownMenuContentProps = Omit<
  React.HTMLAttributes<HTMLElement>,
  "onSelect"
> & {
  align?: "start" | "center" | "end";
  side?: "top" | "right" | "bottom" | "left";
  sideOffset?: number;
  alignOffset?: number;
  loop?: boolean;
  onEscapeKeyDown?: React.KeyboardEventHandler<HTMLElement>;
  onCloseAutoFocus?: (event: Event) => void;
};

type DropdownMenuSelectEvent =
  | React.MouseEvent<HTMLElement>
  | React.KeyboardEvent<HTMLElement>;

type DropdownMenuItemProps = Omit<
  React.HTMLAttributes<HTMLDivElement>,
  "onSelect"
> & {
  asChild?: boolean;
  inset?: boolean;
  variant?: "default" | "destructive";
  disabled?: boolean;
  onSelect?: (event: DropdownMenuSelectEvent) => void;
};

type DropdownMenuCheckboxItemProps = DropdownMenuItemProps & {
  checked?: boolean | "indeterminate";
  defaultChecked?: boolean;
  onCheckedChange?: (checked: boolean) => void;
};

type DropdownMenuRadioGroupProps = {
  children?: React.ReactNode;
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
};

type DropdownMenuRadioItemProps = DropdownMenuItemProps & {
  value: string;
};

type DropdownMenuLabelProps = React.HTMLAttributes<HTMLDivElement> & {
  inset?: boolean;
};

type DropdownMenuGroupProps = {
  children?: React.ReactNode;
};

type DropdownMenuSubProps = {
  children?: React.ReactNode;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
};

type DropdownMenuSubTriggerProps = DropdownMenuItemProps;
type DropdownMenuSubContentProps = DropdownMenuContentProps;

type MenuClickInfo = Parameters<NonNullable<AntdMenuProps["onClick"]>>[0];
type AntdMenuItem = NonNullable<NonNullable<AntdMenuProps["items"]>[number]>;
type SelectionState = Record<string, string | boolean | undefined>;

type MenuBuildContext = {
  closeMenu: () => void;
  selection: SelectionState;
  setSelection: React.Dispatch<React.SetStateAction<SelectionState>>;
};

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

function flattenedChildren(nodes: React.ReactNode): React.ReactNode[] {
  const flattened: React.ReactNode[] = [];
  React.Children.forEach(nodes, (node) => {
    if (React.isValidElement<{ children?: React.ReactNode }>(node) && node.type === React.Fragment) {
      flattened.push(...flattenedChildren(node.props.children));
    } else {
      flattened.push(node);
    }
  });
  return flattened;
}

function elementKey(
  element: React.ReactElement,
  fallback: string
): React.Key {
  return element.key ?? fallback;
}

function closeUnlessPrevented(
  context: MenuBuildContext,
  event: DropdownMenuSelectEvent
) {
  if (!event.defaultPrevented) context.closeMenu();
}

/** rc-menu handles Enter on its focused `<li>` instead of dispatching a click
 * to an asChild anchor/button. Forward that keyboard activation to the marked
 * child so Link routing and native downloads retain their normal behavior. */
export function activateAsChildFromKeyboard(event: {
  type: string;
  currentTarget: EventTarget | null;
}): boolean {
  if (event.type !== "keydown") return false;
  const root = event.currentTarget as {
    querySelector?: (selector: string) => { click: () => void } | null;
  } | null;
  const target = root?.querySelector?.("[data-dropdown-menu-as-child]");
  if (!target) return false;
  target.click();
  return true;
}

function buildMenuItem(
  element: React.ReactElement<DropdownMenuItemProps>,
  path: string,
  context: MenuBuildContext
): AntdMenuItem {
  const {
    children,
    className,
    disabled,
    variant = "default",
    onSelect,
    inset,
    "aria-label": ariaLabel,
    asChild,
  } = element.props;
  const label =
    asChild && React.isValidElement<Record<string, unknown>>(children)
      ? React.cloneElement(children, { "data-dropdown-menu-as-child": "" })
      : children;

  return {
    key: elementKey(element, path),
    label,
    disabled,
    danger: variant === "destructive",
    className: cn(className, inset && "pl-8"),
    "aria-label": ariaLabel,
    "data-slot": "dropdown-menu-item",
    onClick: (info: MenuClickInfo) => {
      const keyboardActivation = info.domEvent.type === "keydown";
      const forwardedKeyboardActivation =
        asChild && keyboardActivation && activateAsChildFromKeyboard(info.domEvent);
      if (forwardedKeyboardActivation) {
        info.domEvent.preventDefault();
        context.closeMenu();
        return;
      }
      onSelect?.(info.domEvent);
      if (keyboardActivation && !info.domEvent.defaultPrevented) {
        info.domEvent.preventDefault();
        context.closeMenu();
        return;
      }
      // Next Link prevents the native event while performing client routing.
      // An asChild navigation item must still close; preventDefault remains the
      // intentional keep-open signal for ordinary menu/radio items.
      if (asChild) context.closeMenu();
      else closeUnlessPrevented(context, info.domEvent);
    },
  } as AntdMenuItem;
}

function buildCheckboxItem(
  element: React.ReactElement<DropdownMenuCheckboxItemProps>,
  path: string,
  context: MenuBuildContext
): AntdMenuItem {
  const stateKey = `checkbox:${path}`;
  const {
    children,
    className,
    disabled,
    checked,
    defaultChecked = false,
    onCheckedChange,
    onSelect,
    inset,
    "aria-label": ariaLabel,
  } = element.props;
  const mergedChecked =
    checked === "indeterminate"
      ? "mixed"
      : checked ?? context.selection[stateKey] ?? defaultChecked;

  return {
    key: elementKey(element, path),
    label: children,
    disabled,
    role: "menuitemcheckbox",
    "aria-checked": mergedChecked,
    "aria-label": ariaLabel,
    "data-slot": "dropdown-menu-checkbox-item",
    "data-state": mergedChecked === true ? "checked" : "unchecked",
    className: cn(className, inset && "pl-8"),
    onClick: (info: MenuClickInfo) => {
      const nextChecked = mergedChecked !== true;
      if (checked === undefined) {
        context.setSelection((current) => ({
          ...current,
          [stateKey]: nextChecked,
        }));
      }
      onCheckedChange?.(nextChecked);
      onSelect?.(info.domEvent);
      closeUnlessPrevented(context, info.domEvent);
    },
  } as AntdMenuItem;
}

function collectRadioItems(
  nodes: React.ReactNode,
  group: React.ReactElement<DropdownMenuRadioGroupProps>,
  path: string,
  context: MenuBuildContext
): AntdMenuItem[] {
  const stateKey = `radio:${path}`;
  const selectedValue =
    group.props.value ??
    (context.selection[stateKey] as string | undefined) ??
    group.props.defaultValue;
  const items: AntdMenuItem[] = [];

  flattenedChildren(nodes).forEach((node, index) => {
    if (!React.isValidElement<{ children?: React.ReactNode }>(node)) return;

    if (!isElementOfType(node, DropdownMenuRadioItem)) {
      items.push(
        ...collectRadioItems(
          node.props.children,
          group,
          `${path}.${index}`,
          context
        )
      );
      return;
    }

    const {
      children,
      className,
      disabled,
      value,
      onSelect,
      inset,
      "aria-label": ariaLabel,
    } = node.props;
    const isChecked = selectedValue === value;
    items.push({
      key: elementKey(node, `${path}.radio.${index}`),
      label: children,
      disabled,
      role: "menuitemradio",
      "aria-checked": isChecked,
      "aria-label": ariaLabel,
      "data-slot": "dropdown-menu-radio-item",
      "data-state": isChecked ? "checked" : "unchecked",
      className: cn(className, inset && "pl-8"),
      itemIcon: isChecked ? (
        <Circle aria-hidden="true" weight="fill" className="size-2" />
      ) : null,
      onClick: (info: MenuClickInfo) => {
        if (group.props.value === undefined) {
          context.setSelection((current) => ({
            ...current,
            [stateKey]: value,
          }));
        }
        group.props.onValueChange?.(value);
        onSelect?.(info.domEvent);
        closeUnlessPrevented(context, info.domEvent);
      },
    } as AntdMenuItem);
  });

  return items;
}

function buildSubMenu(
  element: React.ReactElement<DropdownMenuSubProps>,
  path: string,
  context: MenuBuildContext
): AntdMenuItem | null {
  const trigger = findFirstElement(element.props.children, DropdownMenuSubTrigger);
  const content = findFirstElement(element.props.children, DropdownMenuSubContent);
  if (!trigger || !content) return null;

  return {
    key: elementKey(element, path),
    label: trigger.props.children,
    disabled: trigger.props.disabled,
    className: trigger.props.className,
    "data-slot": "dropdown-menu-sub-trigger",
    children: buildMenuItems(content.props.children, `${path}.sub`, context),
    popupClassName: content.props.className,
  } as AntdMenuItem;
}

function buildMenuItems(
  nodes: React.ReactNode,
  path: string,
  context: MenuBuildContext
): AntdMenuItem[] {
  const items: AntdMenuItem[] = [];
  let pendingLabel: React.ReactElement<DropdownMenuLabelProps> | null = null;
  let pendingItems: AntdMenuItem[] = [];

  const flushGroup = () => {
    if (!pendingLabel) return;
    items.push({
      type: "group",
      key: elementKey(pendingLabel, `${path}.group.${items.length}`),
      label: (
        <span
          data-slot="dropdown-menu-label"
          className={cn(
            "text-xs font-medium text-muted-foreground",
            pendingLabel.props.inset && "pl-6",
            pendingLabel.props.className
          )}
        >
          {pendingLabel.props.children}
        </span>
      ),
      children: pendingItems,
    } as AntdMenuItem);
    pendingLabel = null;
    pendingItems = [];
  };

  const append = (nextItems: AntdMenuItem[]) => {
    if (pendingLabel) pendingItems.push(...nextItems);
    else items.push(...nextItems);
  };

  flattenedChildren(nodes).forEach((node, index) => {
    if (!React.isValidElement<{ children?: React.ReactNode }>(node)) return;
    const itemPath = `${path}.${index}`;
    const nestedChildren = node.props.children;

    if (isElementOfType(node, DropdownMenuLabel)) {
      flushGroup();
      pendingLabel = node;
      return;
    }

    if (isElementOfType(node, DropdownMenuSeparator)) {
      flushGroup();
      items.push({
        type: "divider",
        key: elementKey(node, `${itemPath}.separator`),
        className: node.props.className,
      } as AntdMenuItem);
      return;
    }

    if (isElementOfType(node, DropdownMenuItem)) {
      append([buildMenuItem(node, itemPath, context)]);
      return;
    }

    if (isElementOfType(node, DropdownMenuCheckboxItem)) {
      append([buildCheckboxItem(node, itemPath, context)]);
      return;
    }

    if (isElementOfType(node, DropdownMenuRadioGroup)) {
      append(
        collectRadioItems(node.props.children, node, itemPath, context)
      );
      return;
    }

    if (isElementOfType(node, DropdownMenuGroup)) {
      append(buildMenuItems(node.props.children, `${itemPath}.group`, context));
      return;
    }

    if (isElementOfType(node, DropdownMenuSub)) {
      const subMenu = buildSubMenu(node, itemPath, context);
      if (subMenu) append([subMenu]);
      return;
    }

    append(buildMenuItems(nestedChildren, itemPath, context));
  });

  flushGroup();
  return items;
}

type TriggerChildProps = React.ButtonHTMLAttributes<HTMLButtonElement> & {
  ref?: React.Ref<HTMLButtonElement>;
  "data-slot"?: string;
  "data-state"?: "open" | "closed";
};

function renderTrigger(
  descriptor: React.ReactElement<DropdownMenuTriggerProps>,
  open: boolean,
  ref: React.RefObject<HTMLButtonElement | null>
): React.ReactElement {
  const { asChild, children, className, ...triggerProps } = descriptor.props;
  const sharedProps = {
    ...triggerProps,
    ref,
    "aria-haspopup": "menu" as const,
    "aria-expanded": open,
    "data-slot": "dropdown-menu-trigger",
    "data-state": open ? ("open" as const) : ("closed" as const),
  };

  if (asChild && React.isValidElement<TriggerChildProps>(children)) {
    return React.cloneElement(children, {
      ...sharedProps,
      className: cn(children.props.className, className),
    });
  }

  return (
    <button type="button" className={className} {...sharedProps}>
      {children}
    </button>
  );
}

function toPlacement(
  side: DropdownMenuContentProps["side"] = "bottom",
  align: DropdownMenuContentProps["align"] = "center"
) {
  if (side === "top" || side === "bottom") {
    const suffix =
      align === "start" ? "Left" : align === "end" ? "Right" : "Center";
    return `${side}${suffix}` as const;
  }
  const suffix = align === "start" ? "Top" : align === "end" ? "Bottom" : "";
  return `${side}${suffix}` as const;
}

function DropdownMenu({
  children,
  open,
  defaultOpen = false,
  onOpenChange,
}: DropdownMenuRootProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(defaultOpen);
  const [selection, setSelection] = React.useState<SelectionState>({});
  const [restoreFocusAfterClose, setRestoreFocusAfterClose] = React.useState(false);
  const triggerRef = React.useRef<HTMLButtonElement>(null);
  const mergedOpen = open === undefined ? uncontrolledOpen : open;
  const trigger = findFirstElement(children, DropdownMenuTrigger);
  const content = findFirstElement(children, DropdownMenuContent);
  const closeAutoFocus = content?.props.onCloseAutoFocus;

  const setOpen = React.useCallback(
    (nextOpen: boolean) => {
      if (nextOpen) setRestoreFocusAfterClose(false);
      if (open === undefined) setUncontrolledOpen(nextOpen);
      onOpenChange?.(nextOpen);
    },
    [onOpenChange, open]
  );
  const closeMenu = React.useCallback(() => {
    setRestoreFocusAfterClose(true);
    setOpen(false);
  }, [setOpen]);

  React.useEffect(() => {
    if (mergedOpen || !restoreFocusAfterClose) return;
    requestAnimationFrame(() => {
      const event = new Event("dropdown-menu-close-auto-focus", {
        cancelable: true,
      });
      closeAutoFocus?.(event);
      if (!event.defaultPrevented) triggerRef.current?.focus();
    });
  }, [closeAutoFocus, mergedOpen, restoreFocusAfterClose]);

  if (!trigger || !content) return null;

  const buildContext: MenuBuildContext = {
    closeMenu,
    selection,
    setSelection,
  };
  const items = buildMenuItems(content.props.children, "root", buildContext);
  const {
    className: contentClassName,
    align,
    side,
    sideOffset = 4,
    alignOffset = 0,
    onEscapeKeyDown,
    onKeyDown: contentOnKeyDown,
  } = content.props;

  return (
    <AntdDropdown
      open={mergedOpen}
      onOpenChange={setOpen}
      trigger={["click"]}
      autoFocus
      destroyOnHidden
      placement={toPlacement(side, align)}
      align={{ offset: [alignOffset, sideOffset] }}
      menu={{
        items,
        selectable: true,
        multiple: true,
        selectedKeys: [],
        onKeyDown: (event) => {
          contentOnKeyDown?.(event);
          if (event.defaultPrevented || event.key !== "Escape") return;
          onEscapeKeyDown?.(event);
          if (event.defaultPrevented) return;
          event.stopPropagation();
          event.nativeEvent.stopImmediatePropagation();
          closeMenu();
        },
      }}
      classNames={{ root: cn("bc-dropdown-menu-content", contentClassName) }}
    >
      {renderTrigger(trigger, mergedOpen, triggerRef)}
    </AntdDropdown>
  );
}

const DropdownMenuTrigger: React.FC<DropdownMenuTriggerProps> = () => null;

const DropdownMenuContent: React.FC<DropdownMenuContentProps> = () => null;

const DropdownMenuGroup: React.FC<DropdownMenuGroupProps> = () => null;

function DropdownMenuPortal({ children }: { children?: React.ReactNode }) {
  return children;
}

const DropdownMenuItem: React.FC<DropdownMenuItemProps> = () => null;

const DropdownMenuCheckboxItem: React.FC<DropdownMenuCheckboxItemProps> = () =>
  null;

const DropdownMenuRadioGroup: React.FC<DropdownMenuRadioGroupProps> = () => null;

const DropdownMenuRadioItem: React.FC<DropdownMenuRadioItemProps> = () => null;

const DropdownMenuLabel: React.FC<DropdownMenuLabelProps> = () => null;

const DropdownMenuSeparator: React.FC<React.HTMLAttributes<HTMLDivElement>> =
  () => null;

function DropdownMenuShortcut({
  className,
  ...props
}: React.HTMLAttributes<HTMLSpanElement>) {
  return (
    <span
      data-slot="dropdown-menu-shortcut"
      className={cn("ml-auto text-xs tracking-widest", className)}
      {...props}
    />
  );
}

const DropdownMenuSub: React.FC<DropdownMenuSubProps> = () => null;

const DropdownMenuSubTrigger: React.FC<DropdownMenuSubTriggerProps> = () => null;

const DropdownMenuSubContent: React.FC<DropdownMenuSubContentProps> = () => null;

export {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
};

export type {
  DropdownMenuCheckboxItemProps,
  DropdownMenuContentProps,
  DropdownMenuItemProps,
  DropdownMenuRadioGroupProps,
  DropdownMenuRadioItemProps,
  DropdownMenuRootProps,
  DropdownMenuSelectEvent,
  DropdownMenuTriggerProps,
};
