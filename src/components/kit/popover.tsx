"use client";

import * as React from "react";
import { Dropdown as AntdDropdown } from "antd";

import { cn } from "@/lib/utils";

type PopoverRootProps = {
  children?: React.ReactNode;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  modal?: boolean;
};

type PopoverTriggerProps = React.ButtonHTMLAttributes<HTMLButtonElement> & {
  asChild?: boolean;
};

type PopoverAnchorProps = React.HTMLAttributes<HTMLDivElement> & {
  asChild?: boolean;
};

type PopoverContentBaseProps = Omit<
  React.HTMLAttributes<HTMLDivElement>,
  "aria-label" | "aria-labelledby"
> & {
  side?: "top" | "right" | "bottom" | "left";
  sideOffset?: number;
  align?: "start" | "center" | "end";
  alignOffset?: number;
  avoidCollisions?: boolean;
  onEscapeKeyDown?: React.KeyboardEventHandler<HTMLElement>;
  onOpenAutoFocus?: (event: Event) => void;
  onCloseAutoFocus?: (event: Event) => void;
  onInteractOutside?: (event: Event) => void;
  onPointerDownOutside?: (event: Event) => void;
};

type PopoverContentProps = PopoverContentBaseProps &
  (
    | { "aria-label": string; "aria-labelledby"?: string }
    | { "aria-label"?: string; "aria-labelledby": string }
  );

type PopoverPlacement =
  | "top"
  | "topLeft"
  | "topRight"
  | "bottom"
  | "bottomLeft"
  | "bottomRight"
  | "left"
  | "leftTop"
  | "leftBottom"
  | "right"
  | "rightTop"
  | "rightBottom";

export function popoverPlacement(
  side: NonNullable<PopoverContentBaseProps["side"]>,
  align: NonNullable<PopoverContentBaseProps["align"]>
): PopoverPlacement {
  if (align === "center") return side;
  if (side === "top" || side === "bottom") {
    return `${side}${align === "start" ? "Left" : "Right"}`;
  }
  return `${side}${align === "start" ? "Top" : "Bottom"}`;
}

function relativePageFocusTarget(
  trigger: HTMLElement | null,
  content: HTMLElement | null,
  backwards: boolean
): HTMLElement | null {
  if (!trigger) return null;
  const candidates = Array.from(
    document.querySelectorAll<HTMLElement>(
      "button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex='-1'])"
    )
  ).filter((element) => {
    if (element === content || content?.contains(element)) return false;
    const style = getComputedStyle(element);
    return style.display !== "none" && style.visibility !== "hidden";
  });
  const triggerIndex = candidates.indexOf(trigger);
  if (triggerIndex < 0) return trigger;
  return candidates[triggerIndex + (backwards ? -1 : 1)] ?? trigger;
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

type TriggerChildProps = React.ButtonHTMLAttributes<HTMLButtonElement> & {
  ref?: React.Ref<HTMLButtonElement>;
  "data-slot"?: string;
  "data-state"?: "open" | "closed";
};

function renderTrigger(
  descriptor: React.ReactElement<PopoverTriggerProps>,
  open: boolean,
  contentId: string,
  ref: React.RefObject<HTMLButtonElement | null>
): React.ReactElement {
  const {
    asChild,
    children,
    className,
    onClick: descriptorOnClick,
    ...triggerProps
  } = descriptor.props;

  const sharedProps = {
    ...triggerProps,
    ref,
    "aria-haspopup": "dialog" as const,
    "aria-expanded": open,
    "aria-controls": contentId,
    "data-slot": "popover-trigger",
    "data-state": open ? ("open" as const) : ("closed" as const),
  };

  if (asChild && React.isValidElement<TriggerChildProps>(children)) {
    const childOnClick = children.props.onClick;
    return React.cloneElement(children, {
      ...sharedProps,
      className: cn(children.props.className, className),
      onClick: (event: React.MouseEvent<HTMLButtonElement>) => {
        childOnClick?.(event);
        if (event.defaultPrevented) return;
        descriptorOnClick?.(event);
      },
    });
  }

  return (
    <button
      type="button"
      className={className}
      onClick={(event) => {
        descriptorOnClick?.(event);
      }}
      {...sharedProps}
    >
      {children}
    </button>
  );
}

function Popover({
  children,
  open,
  defaultOpen = false,
  onOpenChange,
}: PopoverRootProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(defaultOpen);
  const triggerRef = React.useRef<HTMLButtonElement>(null);
  const contentRef = React.useRef<HTMLDivElement>(null);
  const tabExitTargetRef = React.useRef<HTMLElement | null>(null);
  const wasOpen = React.useRef(false);
  const rawId = React.useId();
  const contentId = `popover-${rawId}`;
  const mergedOpen = open === undefined ? uncontrolledOpen : open;
  const trigger = findFirstElement(children, PopoverTrigger);
  const content = findFirstElement(children, PopoverContent);
  const openAutoFocus = content?.props.onOpenAutoFocus;
  const closeAutoFocus = content?.props.onCloseAutoFocus;

  const setOpen = React.useCallback(
    (nextOpen: boolean) => {
      if (open === undefined) setUncontrolledOpen(nextOpen);
      onOpenChange?.(nextOpen);
    },
    [onOpenChange, open]
  );

  React.useEffect(() => {
    if (mergedOpen && !wasOpen.current) {
      tabExitTargetRef.current = null;
      queueMicrotask(() => {
        const event = new Event("popover-open-auto-focus", { cancelable: true });
        openAutoFocus?.(event);
        if (event.defaultPrevented) return;
        const focusTarget =
          contentRef.current?.querySelector<HTMLElement>(
            "input:not([disabled]), button:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex='-1'])"
          ) ??
          contentRef.current?.querySelector<HTMLElement>("[data-slot='command']");
        (focusTarget ?? contentRef.current)?.focus();
      });
    } else if (!mergedOpen && wasOpen.current) {
      queueMicrotask(() => {
        const event = new Event("popover-close-auto-focus", { cancelable: true });
        closeAutoFocus?.(event);
        if (!event.defaultPrevented) {
          (tabExitTargetRef.current ?? triggerRef.current)?.focus();
        }
        tabExitTargetRef.current = null;
      });
    }
    wasOpen.current = mergedOpen;
  }, [closeAutoFocus, mergedOpen, openAutoFocus]);

  if (!trigger || !content) return null;

  const {
    children: contentChildren,
    className,
    "aria-label": ariaLabel,
    "aria-labelledby": ariaLabelledBy,
    "aria-describedby": ariaDescribedBy,
    side = "bottom",
    sideOffset = 4,
    align = "center",
    alignOffset = 0,
    avoidCollisions = true,
    onEscapeKeyDown,
    onOpenAutoFocus: _onOpenAutoFocus,
    onCloseAutoFocus: _onCloseAutoFocus,
    onInteractOutside,
    onPointerDownOutside,
    onKeyDown: contentOnKeyDown,
    ...contentProps
  } = content.props;
  void _onOpenAutoFocus;
  void _onCloseAutoFocus;

  const verticalSide = side === "top" || side === "bottom";
  const placement = popoverPlacement(side, align);
  const offset: [number, number] = verticalSide
    ? [alignOffset, side === "top" ? -sideOffset : sideOffset]
    : [side === "left" ? -sideOffset : sideOffset, alignOffset];

  const popup = (
    <div
      ref={contentRef}
      id={contentId}
      role="dialog"
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      aria-describedby={ariaDescribedBy}
      tabIndex={-1}
      data-slot="popover-content"
      data-state={mergedOpen ? "open" : "closed"}
      className={cn("rounded-md border bg-popover p-4 text-sm text-popover-foreground shadow-md", className)}
      {...contentProps}
      onKeyDown={(event) => {
        contentOnKeyDown?.(event);
        if (event.defaultPrevented) return;
        if (event.key === "Tab") {
          // rc-dropdown installs a window-level Tab handler intended for Menu.
          // This popup is an interactive, non-modal dialog: keep the native Tab
          // sequence and stop that menu-only handler from stealing focus.
          event.stopPropagation();
          event.nativeEvent.stopImmediatePropagation();
          const focusable = Array.from(
            contentRef.current?.querySelectorAll<HTMLElement>(
              "button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex='-1'])"
            ) ?? []
          );
          const currentIndex = focusable.indexOf(document.activeElement as HTMLElement);
          const leavingStart = event.shiftKey && currentIndex <= 0;
          const leavingEnd = !event.shiftKey && currentIndex === focusable.length - 1;
          if (leavingStart || leavingEnd || focusable.length === 0) {
            event.preventDefault();
            tabExitTargetRef.current = relativePageFocusTarget(
              triggerRef.current,
              contentRef.current,
              event.shiftKey
            );
            setOpen(false);
          }
          return;
        }
        if (event.key === "Escape") {
          onEscapeKeyDown?.(event);
          if (event.defaultPrevented) return;
          event.stopPropagation();
          setOpen(false);
          return;
        }
      }}
    >
      {contentChildren}
    </div>
  );

  return (
    <AntdDropdown
        open={mergedOpen}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            const outsideEvent = new Event("popover-interact-outside", { cancelable: true });
            onPointerDownOutside?.(outsideEvent);
            onInteractOutside?.(outsideEvent);
            if (outsideEvent.defaultPrevented) return;
          }
          setOpen(nextOpen);
        }}
        trigger={["click"]}
        placement={placement}
        align={{ offset }}
        autoAdjustOverflow={avoidCollisions}
        menu={{ items: [] }}
        popupRender={() => popup}
        destroyOnHidden
      >
      {renderTrigger(trigger, mergedOpen, contentId, triggerRef)}
    </AntdDropdown>
  );
}

const PopoverTrigger: React.FC<PopoverTriggerProps> = () => null;

const PopoverAnchor: React.FC<PopoverAnchorProps> = () => null;

const PopoverContent: React.FC<PopoverContentProps> = () => null;

Popover.displayName = "Popover";
PopoverTrigger.displayName = "PopoverTrigger";
PopoverAnchor.displayName = "PopoverAnchor";
PopoverContent.displayName = "PopoverContent";

export { Popover, PopoverAnchor, PopoverContent, PopoverTrigger };
export type {
  PopoverAnchorProps,
  PopoverContentProps,
  PopoverRootProps,
  PopoverTriggerProps,
};
