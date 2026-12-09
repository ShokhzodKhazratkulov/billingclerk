"use client";

/**
 * Side-anchored compatibility Sheet over Ant Design 6 Drawer.
 *
 * Drawer owns the body portal, mask, scroll lock, focus trap/restoration,
 * Escape handling, and enter/leave motion. The legacy compound names and
 * side/size classes remain available so existing consumers can migrate by
 * import path. There is deliberately no nested ConfigProvider.
 */
import * as React from "react";
import { Button as AntButton, Drawer } from "antd";
import { X } from "@/components/kit/icons";

import {
  CompoundControl,
  decorateSemanticSlots,
  inspectSemanticSlot,
  type CompoundControlProps,
  type OverlayOpenState,
  type OverlayRootProps,
  useOverlayOpenState,
} from "@/components/kit/dialog";
import { cn } from "@/lib/utils";

type SheetSide = "top" | "right" | "bottom" | "left";

const SheetContext = React.createContext<OverlayOpenState | null>(null);

function useSheetContext(component: string): OverlayOpenState {
  const context = React.useContext(SheetContext);
  if (!context) throw new Error(`${component} must be used within Sheet`);
  return context;
}

export interface SheetProps extends OverlayRootProps {
  /** Kept for source compatibility. This adapter is always a modal Drawer. */
  modal?: boolean;
}

function Sheet({ children, ...stateProps }: SheetProps) {
  const state = useOverlayOpenState(stateProps);
  return (
    <SheetContext.Provider value={state}>{children}</SheetContext.Provider>
  );
}

function SheetTrigger(props: CompoundControlProps) {
  const { requestOpen } = useSheetContext("SheetTrigger");
  return (
    <CompoundControl
      {...props}
      action={() => requestOpen(true)}
      slot="sheet-trigger"
    />
  );
}

function SheetClose(props: CompoundControlProps) {
  const { requestOpen } = useSheetContext("SheetClose");
  return (
    <CompoundControl
      {...props}
      action={() => requestOpen(false)}
      slot="sheet-close"
    />
  );
}

type SheetDismissEvent =
  | React.MouseEvent
  | React.KeyboardEvent<Element>
  | KeyboardEvent;

function isSheetEscapeEvent(
  event: SheetDismissEvent
): event is React.KeyboardEvent | KeyboardEvent {
  return "key" in event && event.key === "Escape";
}

const SIDE_SIZE_CLASS: Record<SheetSide, string> = {
  right:
    "w-screen max-w-none sm:w-[520px] sm:max-w-[92vw]",
  left:
    "w-screen max-w-none sm:w-[520px] sm:max-w-[92vw]",
  top: "h-auto max-h-[92vh] w-full",
  bottom: "h-auto max-h-[92vh] w-full",
};

export interface SheetContentProps
  extends Omit<React.HTMLAttributes<HTMLDivElement>, "title"> {
  side?: SheetSide;
  showCloseButton?: boolean;
  overlayClassName?: string;
  forceMount?: boolean;
  onEscapeKeyDown?: (
    event: React.KeyboardEvent<Element> | KeyboardEvent
  ) => void;
  onInteractOutside?: (event: React.MouseEvent<HTMLElement>) => void;
  afterOpenChange?: (open: boolean) => void;
}

const SheetContent = React.forwardRef<HTMLDivElement, SheetContentProps>(
  function SheetContent(
    {
      className,
      overlayClassName,
      children,
      side = "right",
      showCloseButton = true,
      forceMount = false,
      onEscapeKeyDown,
      onInteractOutside,
      afterOpenChange,
      style,
      "aria-label": ariaLabel,
      "aria-labelledby": ariaLabelledBy,
      "aria-describedby": ariaDescribedBy,
      ...bodyProps
    },
    forwardedRef
  ) {
    const { open, requestOpen } = useSheetContext("SheetContent");
    const generatedTitleId = React.useId();
    const generatedDescriptionId = React.useId();
    const title = inspectSemanticSlot(children, SheetTitle);
    const description = inspectSemanticSlot(children, SheetDescription);
    const titleId = title.id ?? generatedTitleId;
    const descriptionId = description.id ?? generatedDescriptionId;
    const resolvedLabelledBy =
      ariaLabelledBy ?? (title.found ? titleId : undefined);
    const resolvedDescribedBy =
      ariaDescribedBy ?? (description.found ? descriptionId : undefined);
    const decoratedChildren = decorateSemanticSlots(children, [
      { component: SheetTitle, id: titleId },
      { component: SheetDescription, id: descriptionId },
    ]);

    const handleDismiss = React.useCallback(
      (event: SheetDismissEvent) => {
        if (isSheetEscapeEvent(event)) {
          onEscapeKeyDown?.(event);
        } else {
          onInteractOutside?.(event as React.MouseEvent<HTMLElement>);
        }
        if (!event.defaultPrevented) requestOpen(false);
      },
      [onEscapeKeyDown, onInteractOutside, requestOpen]
    );

    const setBodyRef = React.useCallback(
      (node: HTMLDivElement | null) => {
        if (typeof forwardedRef === "function") forwardedRef(node);
        else if (forwardedRef) forwardedRef.current = node;
      },
      [forwardedRef]
    );

    // Ant writes the Drawer size inline. A final undefined semantic style
    // clears that axis, allowing the legacy responsive width/height classes
    // (including each consumer's override) to remain authoritative.
    const wrapperStyle: React.CSSProperties =
      side === "left" || side === "right"
        ? { width: undefined, ...style }
        : { height: undefined, ...style };

    return (
      <Drawer
        open={open}
        onClose={handleDismiss}
        afterOpenChange={afterOpenChange}
        placement={side}
        title={null}
        closable={false}
        keyboard
        mask={{ enabled: true, closable: true }}
        destroyOnHidden
        forceRender={forceMount}
        push={false}
        focusable={{ trap: true, focusTriggerAfterClose: true }}
        aria-label={ariaLabel ?? (title.found ? undefined : "Panel")}
        aria-labelledby={resolvedLabelledBy}
        aria-describedby={resolvedDescribedBy}
        classNames={{
          mask: overlayClassName,
          wrapper: cn(SIDE_SIZE_CLASS[side], className),
          section: "bc-kit-sheet-section",
        }}
        styles={{
          wrapper: wrapperStyle,
          body: {
            display: "flex",
            minHeight: 0,
            flexDirection: "column",
            padding: 0,
          },
        }}
      >
        <div
          {...bodyProps}
          ref={setBodyRef}
          data-slot="sheet-content"
          data-side={side}
          style={style}
          className={cn(
            "relative flex h-full min-h-0 w-full flex-col bg-background shadow-2xl outline-none",
            className
          )}
        >
          {decoratedChildren}
          {showCloseButton && (
            <AntButton
              type="text"
              size="small"
              aria-label="Close panel"
              data-slot="sheet-close"
              className="absolute top-3 right-3"
              icon={<X aria-hidden="true" focusable="false" />}
              onClick={() => requestOpen(false)}
            />
          )}
        </div>
      </Drawer>
    );
  }
);

function SheetHeader({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      {...props}
      data-slot="sheet-header"
      className={cn("flex flex-col gap-1.5 border-b bg-muted/30 p-5", className)}
    />
  );
}

function SheetFooter({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      {...props}
      data-slot="sheet-footer"
      className={cn("mt-auto flex flex-col gap-2 border-t p-5", className)}
    />
  );
}

const SheetTitle = React.forwardRef<
  HTMLHeadingElement,
  React.HTMLAttributes<HTMLHeadingElement>
>(function SheetTitle({ className, ...props }, ref) {
  return (
    <h2
      {...props}
      ref={ref}
      data-slot="sheet-title"
      className={cn(
        "font-heading text-lg leading-none font-semibold text-foreground",
        className
      )}
    />
  );
});

const SheetDescription = React.forwardRef<
  HTMLParagraphElement,
  React.HTMLAttributes<HTMLParagraphElement>
>(function SheetDescription({ className, ...props }, ref) {
  return (
    <p
      {...props}
      ref={ref}
      data-slot="sheet-description"
      className={cn("text-sm text-muted-foreground", className)}
    />
  );
});

export {
  Sheet,
  SheetTrigger,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetFooter,
  SheetTitle,
  SheetDescription,
};
