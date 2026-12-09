"use client";

import * as React from "react";
import { Tooltip as AntdTooltip } from "antd";

import { cn } from "@/lib/utils";

type TooltipPlacement =
  | "top"
  | "left"
  | "right"
  | "bottom"
  | "topLeft"
  | "topRight"
  | "bottomLeft"
  | "bottomRight"
  | "leftTop"
  | "leftBottom"
  | "rightTop"
  | "rightBottom";

type TooltipProviderProps = {
  children?: React.ReactNode;
  delayDuration?: number;
  skipDelayDuration?: number;
  disableHoverableContent?: boolean;
};

const TooltipDelayContext = React.createContext(300);

function TooltipProvider({
  children,
  delayDuration = 300,
}: TooltipProviderProps) {
  return (
    <TooltipDelayContext.Provider value={delayDuration}>
      {children}
    </TooltipDelayContext.Provider>
  );
}

type TooltipRootProps = {
  children?: React.ReactNode;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  delayDuration?: number;
  disableHoverableContent?: boolean;
};

type TooltipTriggerProps = React.ButtonHTMLAttributes<HTMLButtonElement> & {
  asChild?: boolean;
};

type TooltipContentProps = React.HTMLAttributes<HTMLDivElement> & {
  side?: "top" | "right" | "bottom" | "left";
  align?: "start" | "center" | "end";
  sideOffset?: number;
  alignOffset?: number;
  avoidCollisions?: boolean;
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

function toPlacement(
  side: TooltipContentProps["side"] = "top",
  align: TooltipContentProps["align"] = "center"
): TooltipPlacement {
  if (align === "center") return side;
  const suffix = align === "start" ? "Left" : "Right";
  if (side === "top" || side === "bottom") return `${side}${suffix}`;
  const verticalSuffix = align === "start" ? "Top" : "Bottom";
  return `${side}${verticalSuffix}`;
}

type TriggerChildProps = React.HTMLAttributes<HTMLElement> & {
  disabled?: boolean;
  "data-slot"?: string;
};

function renderTrigger(
  descriptor: React.ReactElement<TooltipTriggerProps>
): React.ReactElement {
  const { asChild, children, className, ...triggerProps } = descriptor.props;
  if (asChild && React.isValidElement<TriggerChildProps>(children)) {
    return React.cloneElement(children, {
      ...triggerProps,
      className: cn(children.props.className, className),
      "data-slot": "tooltip-trigger",
    });
  }

  return (
    <button
      type="button"
      data-slot="tooltip-trigger"
      className={className}
      {...triggerProps}
    >
      {children}
    </button>
  );
}

function Tooltip({
  children,
  open,
  defaultOpen,
  onOpenChange,
  delayDuration,
}: TooltipRootProps) {
  const providerDelay = React.useContext(TooltipDelayContext);
  const trigger = findFirstElement(children, TooltipTrigger);
  const content = findFirstElement(children, TooltipContent);

  if (!trigger || !content) return null;

  const {
    children: contentChildren,
    className,
    side,
    align,
    sideOffset: _sideOffset,
    alignOffset: _alignOffset,
    avoidCollisions: _avoidCollisions,
    ...contentProps
  } = content.props;
  void _sideOffset;
  void _alignOffset;
  void _avoidCollisions;

  return (
    <AntdTooltip
      title={
        <span data-slot="tooltip-content" {...contentProps}>
          {contentChildren}
        </span>
      }
      placement={toPlacement(side, align)}
      open={open}
      defaultOpen={defaultOpen}
      onOpenChange={onOpenChange}
      mouseEnterDelay={(delayDuration ?? providerDelay) / 1000}
      destroyOnHidden
      classNames={{ container: className }}
    >
      {renderTrigger(trigger)}
    </AntdTooltip>
  );
}

const TooltipTrigger: React.FC<TooltipTriggerProps> = () => null;

const TooltipContent: React.FC<TooltipContentProps> = () => null;

TooltipProvider.displayName = "TooltipProvider";
Tooltip.displayName = "Tooltip";
TooltipTrigger.displayName = "TooltipTrigger";
TooltipContent.displayName = "TooltipContent";

export { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger };
export type {
  TooltipContentProps,
  TooltipProviderProps,
  TooltipRootProps,
  TooltipTriggerProps,
};
