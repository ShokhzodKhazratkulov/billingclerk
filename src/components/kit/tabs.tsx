"use client";

import * as React from "react";
import { Tabs as AntdTabs, type TabsProps as AntdTabsProps } from "antd";

import { cn } from "@/lib/utils";

type TabsRootProps = {
  children?: React.ReactNode;
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  orientation?: "horizontal" | "vertical";
  dir?: "ltr" | "rtl";
  activationMode?: "automatic" | "manual";
  className?: string;
};

type TabsVariant = "underline" | "pill";

type TabsListProps = React.HTMLAttributes<HTMLDivElement> & {
  variant?: TabsVariant;
  loop?: boolean;
};

type TabsTriggerProps = Omit<
  React.ButtonHTMLAttributes<HTMLButtonElement>,
  "value"
> & {
  value: string;
};

type TabsContentProps = React.HTMLAttributes<HTMLDivElement> & {
  value: string;
  forceMount?: true;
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

function collectElements<P>(
  nodes: React.ReactNode,
  component: React.ComponentType<P>,
  matches: React.ReactElement<P>[] = []
): React.ReactElement<P>[] {
  React.Children.forEach(nodes, (node) => {
    if (!React.isValidElement<{ children?: React.ReactNode }>(node)) return;
    if (isElementOfType(node, component)) {
      matches.push(node);
      return;
    }
    collectElements(node.props.children, component, matches);
  });
  return matches;
}

/**
 * Resolve the tab that should actually be active.
 *
 * A trigger can disappear while it IS the active one: the Trip drawer's "Plan"
 * tab exists only while `trip.status === "Planning"`, so "Mark ready" unmounts
 * the very trigger the user is standing on. Ant renders an EMPTY content region
 * for an `activeKey` with no matching item (measured: `ant-tabs-body` holder
 * renders with no children and every trigger reports `aria-selected="false"`),
 * so an unreconciled value hands the user a blank panel.
 *
 * Falling back to the first live trigger keeps the surface non-blank. Only the
 * UNCONTROLLED value is reconciled here — when a caller owns `value`, that
 * owner decides the recovery (src/app/jobs/page.tsx resets its own tab state
 * when the "activity" trigger is gated away), and silently overriding it would
 * fight the URL.
 */
function resolveTabsActiveValue(
  activeValue: string | undefined,
  triggerValues: readonly string[]
): string | undefined {
  if (activeValue !== undefined && triggerValues.includes(activeValue)) {
    return activeValue;
  }
  return triggerValues[0];
}

function Tabs({
  children,
  value,
  defaultValue,
  onValueChange,
  orientation = "horizontal",
  dir,
  activationMode: _activationMode = "automatic",
  className,
}: TabsRootProps) {
  void _activationMode;
  const reactId = React.useId();
  const tabsId = `tabs-${reactId}`;
  const list = findFirstElement(children, TabsList);
  const triggers = collectElements(list?.props.children, TabsTrigger);
  const contents = collectElements(children, TabsContent);
  const triggerValues = triggers.map((trigger) => trigger.props.value);
  const [uncontrolledValue, setUncontrolledValue] = React.useState(
    defaultValue ?? triggerValues[0]
  );
  const resolvedUncontrolled = resolveTabsActiveValue(
    uncontrolledValue,
    triggerValues
  );
  if (
    value === undefined &&
    resolvedUncontrolled !== undefined &&
    resolvedUncontrolled !== uncontrolledValue
  ) {
    // Render-phase adjustment of this component's OWN state (React's documented
    // "adjusting state when props change" pattern; it converges because the
    // resolved value is always one of the live triggers). Storing the fallback
    // also stops the dead tab from resurrecting if its trigger remounts later.
    setUncontrolledValue(resolvedUncontrolled);
  }
  const activeValue = value === undefined ? resolvedUncontrolled : value;
  const variant = list?.props.variant ?? "underline";

  const setValue = React.useCallback(
    (nextValue: string) => {
      if (value === undefined) setUncontrolledValue(nextValue);
      onValueChange?.(nextValue);
    },
    [onValueChange, value]
  );

  const items: NonNullable<AntdTabsProps["items"]> = triggers.map((trigger) => {
    const panel = contents.find(
      (content) => content.props.value === trigger.props.value
    );
    const {
      children: triggerChildren,
      className: triggerClassName,
      disabled,
      "aria-label": ariaLabel,
    } = trigger.props;
    const {
      children: panelChildren,
      className: panelClassName,
      forceMount,
      value: panelValue,
      ...panelProps
    } = panel?.props ?? { value: trigger.props.value };
    void panelValue;

    return {
      key: trigger.props.value,
      disabled,
      forceRender: forceMount === true,
      label: (
        <span
          data-slot="tabs-trigger"
          data-state={
            activeValue === trigger.props.value ? "active" : "inactive"
          }
          aria-label={ariaLabel}
          className={cn(
            "inline-flex min-h-6 min-w-6 items-center justify-center gap-1.5",
            triggerClassName
          )}
        >
          {triggerChildren}
        </span>
      ),
      children: panel ? (
        <div
          data-slot="tabs-content"
          className={cn("outline-none", panelClassName)}
          {...panelProps}
        >
          {panelChildren}
        </div>
      ) : undefined,
    };
  });

  return (
    <AntdTabs
      id={tabsId}
      data-slot="tabs"
      className={cn("min-w-0", className)}
      activeKey={activeValue}
      onChange={setValue}
      items={items}
      type={variant === "pill" ? "card" : "line"}
      tabPlacement={orientation === "vertical" ? "start" : "top"}
      direction={dir}
      animated={false}
      classNames={{
        header: cn(
          "min-w-0",
          variant === "pill" ? "rounded-md" : "border-b",
          list?.props.className
        ),
      }}
    />
  );
}

const TabsList: React.FC<TabsListProps> = () => null;

const TabsTrigger: React.FC<TabsTriggerProps> = () => null;

const TabsContent: React.FC<TabsContentProps> = () => null;

Tabs.displayName = "Tabs";
TabsList.displayName = "TabsList";
TabsTrigger.displayName = "TabsTrigger";
TabsContent.displayName = "TabsContent";

export { resolveTabsActiveValue, Tabs, TabsContent, TabsList, TabsTrigger };
export type {
  TabsContentProps,
  TabsListProps,
  TabsRootProps,
  TabsTriggerProps,
  TabsVariant,
};
