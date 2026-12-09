"use client";

/**
 * Compatibility Dialog over Ant Design 6 Modal.
 *
 * The compound exports intentionally mirror the retired house Dialog so
 * consumers can migrate by changing only their import path. Modal owns the
 * portal, mask, scroll lock, focus trap, Escape handling, and focus restore.
 * Ant's regular Modal does not forward aria-labelledby/aria-describedby to
 * its panel, so this adapter connects the legacy DialogTitle and
 * DialogDescription explicitly through `panelRef`.
 *
 * ZERO SERVER IMPORTS (C-8) and no nested ConfigProvider: this module relies
 * on the one root provider in src/app/providers.tsx.
 */
import * as React from "react";
import { Button as AntButton, Modal } from "antd";
import { X } from "@/components/kit/icons";

import { cn } from "@/lib/utils";

export interface OverlayRootProps {
  children?: React.ReactNode;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
}

export interface OverlayOpenState {
  open: boolean;
  requestOpen: (open: boolean) => void;
}

/** Shared by the three compatibility adapters; exported only for kit peers. */
export function useOverlayOpenState({
  open,
  defaultOpen = false,
  onOpenChange,
}: Omit<OverlayRootProps, "children">): OverlayOpenState {
  const controlled = open !== undefined;
  const [internalOpen, setInternalOpen] = React.useState(defaultOpen);
  const resolvedOpen = controlled ? open : internalOpen;

  const requestOpen = React.useCallback(
    (nextOpen: boolean) => {
      if (!controlled) setInternalOpen(nextOpen);
      onOpenChange?.(nextOpen);
    },
    [controlled, onOpenChange]
  );

  return { open: resolvedOpen, requestOpen };
}

export interface CompoundControlProps
  extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "onClick"> {
  asChild?: boolean;
  onClick?: React.MouseEventHandler<HTMLElement>;
}

interface SlottableElementProps extends React.HTMLAttributes<HTMLElement> {
  "data-slot"?: string;
}

interface CompoundControlInternalProps extends CompoundControlProps {
  action: () => void;
  slot: string;
}

/** Native trigger/close seam for the legacy `asChild` composition contract. */
export function CompoundControl({
  action,
  asChild = false,
  children,
  onClick,
  slot,
  type = "button",
  ...props
}: CompoundControlInternalProps) {
  if (asChild) {
    const child = React.Children.only(children);
    if (!React.isValidElement<SlottableElementProps>(child)) {
      throw new Error(`${slot} with asChild requires one valid element child`);
    }

    const childOnClick = child.props.onClick;
    const handleClick: React.MouseEventHandler<HTMLElement> = (event) => {
      childOnClick?.(event);
      if (event.defaultPrevented) return;
      onClick?.(event);
      if (!event.defaultPrevented) action();
    };

    return React.cloneElement(child, {
      ...props,
      "data-slot": slot,
      onClick: handleClick,
    });
  }

  const handleClick: React.MouseEventHandler<HTMLButtonElement> = (event) => {
    onClick?.(event);
    if (!event.defaultPrevented) action();
  };

  return (
    <button
      {...props}
      data-slot={slot}
      type={type}
      onClick={handleClick}
    >
      {children}
    </button>
  );
}

type SemanticChildProps = {
  children?: React.ReactNode;
  id?: string;
};

export type SemanticComponent = React.ElementType;

export interface SemanticSlotInspection {
  found: boolean;
  id?: string;
}

export interface SemanticSlot {
  component: SemanticComponent;
  id: string;
}

/** Finds the first matching compound child even when nested in a Header. */
export function inspectSemanticSlot(
  children: React.ReactNode,
  component: SemanticComponent
): SemanticSlotInspection {
  let found = false;
  let id: string | undefined;

  const visit = (child: React.ReactNode) => {
    if (found || !React.isValidElement<SemanticChildProps>(child)) return;
    if (child.type === component) {
      found = true;
      id = child.props.id;
      return;
    }
    React.Children.forEach(child.props.children, visit);
  };

  React.Children.forEach(children, visit);
  return { found, id };
}

/** Adds stable ids to the first Title/Description while preserving layout. */
export function decorateSemanticSlots(
  children: React.ReactNode,
  slots: readonly SemanticSlot[]
): React.ReactNode {
  const assigned = new Set<SemanticComponent>();

  // React.Children.map always returns an array, even when it receives one
  // element. That shape change is observable by compound `asChild` controls:
  // React.Children.only correctly rejects the resulting one-item array. Keep
  // singleton children as singletons while still mapping real collections.
  const mapChildrenPreservingShape = (
    value: React.ReactNode
  ): React.ReactNode => {
    const count = React.Children.count(value);
    if (count === 0) return value;
    if (count === 1) {
      let onlyChild: React.ReactNode = null;
      React.Children.forEach(value, (child) => {
        onlyChild = child;
      });
      return visit(onlyChild);
    }
    return React.Children.map(value, visit);
  };

  const visit = (child: React.ReactNode): React.ReactNode => {
    if (!React.isValidElement<SemanticChildProps>(child)) return child;

    const slot = slots.find(
      (candidate) =>
        candidate.component === child.type && !assigned.has(candidate.component)
    );
    const nextProps: SemanticChildProps = {};

    if (slot) {
      assigned.add(slot.component);
      nextProps.id = child.props.id ?? slot.id;
    }
    if (child.props.children !== undefined) {
      nextProps.children = mapChildrenPreservingShape(child.props.children);
    }

    return slot || child.props.children !== undefined
      ? React.cloneElement(child, nextProps)
      : child;
  };

  return mapChildrenPreservingShape(children);
}

export type OverlayDismissEvent =
  | React.MouseEvent<HTMLButtonElement>
  | React.KeyboardEvent<HTMLElement>;

export function isEscapeDismissEvent(
  event: OverlayDismissEvent
): event is React.KeyboardEvent<HTMLElement> {
  return "key" in event && event.key === "Escape";
}

type DialogContextValue = OverlayOpenState;

const DialogContext = React.createContext<DialogContextValue | null>(null);

function useDialogContext(component: string): DialogContextValue {
  const context = React.useContext(DialogContext);
  if (!context) throw new Error(`${component} must be used within Dialog`);
  return context;
}

export interface DialogProps extends OverlayRootProps {
  /** Kept for source compatibility. Ant Modal remains modal in this adapter. */
  modal?: boolean;
}

function Dialog({ children, ...stateProps }: DialogProps) {
  const state = useOverlayOpenState(stateProps);
  return (
    <DialogContext.Provider value={state}>{children}</DialogContext.Provider>
  );
}

function DialogTrigger(props: CompoundControlProps) {
  const { requestOpen } = useDialogContext("DialogTrigger");
  return (
    <CompoundControl
      {...props}
      action={() => requestOpen(true)}
      slot="dialog-trigger"
    />
  );
}

function DialogClose(props: CompoundControlProps) {
  const { requestOpen } = useDialogContext("DialogClose");
  return (
    <CompoundControl
      {...props}
      action={() => requestOpen(false)}
      slot="dialog-close"
    />
  );
}

export interface DialogPortalProps {
  children?: React.ReactNode;
  container?: HTMLElement | null;
  forceMount?: boolean;
}

function DialogPortal({ children }: DialogPortalProps) {
  // Modal owns the real body portal; this keeps explicit legacy wrappers valid.
  return <>{children}</>;
}

export type DialogOverlayProps = React.HTMLAttributes<HTMLDivElement> & {
  forceMount?: boolean;
};

function DialogOverlay(props: DialogOverlayProps) {
  // Modal owns the mask and its dismissal behavior.
  void props;
  return null;
}

export interface DialogContentProps
  extends Omit<React.HTMLAttributes<HTMLDivElement>, "title"> {
  showCloseButton?: boolean;
  forceMount?: boolean;
  onEscapeKeyDown?: (event: React.KeyboardEvent<HTMLElement>) => void;
  onInteractOutside?: (event: React.MouseEvent<HTMLElement>) => void;
  afterOpenChange?: (open: boolean) => void;
}

const DialogContent = React.forwardRef<HTMLDivElement, DialogContentProps>(
  function DialogContent(
    {
      className,
      children,
      showCloseButton = true,
      forceMount = false,
      onEscapeKeyDown,
      onInteractOutside,
      afterOpenChange,
      "aria-label": ariaLabel,
      "aria-labelledby": ariaLabelledBy,
      "aria-describedby": ariaDescribedBy,
      ...bodyProps
    },
    forwardedRef
  ) {
    const { open, requestOpen } = useDialogContext("DialogContent");
    const generatedTitleId = React.useId();
    const generatedDescriptionId = React.useId();
    const title = inspectSemanticSlot(children, DialogTitle);
    const description = inspectSemanticSlot(children, DialogDescription);
    const titleId = title.id ?? generatedTitleId;
    const descriptionId = description.id ?? generatedDescriptionId;
    const resolvedLabelledBy =
      ariaLabelledBy ?? (title.found ? titleId : undefined);
    const resolvedDescribedBy =
      ariaDescribedBy ?? (description.found ? descriptionId : undefined);
    const decoratedChildren = decorateSemanticSlots(children, [
      { component: DialogTitle, id: titleId },
      { component: DialogDescription, id: descriptionId },
    ]);

    const setPanelRef = React.useCallback(
      (node: HTMLDivElement | null) => {
        if (!node) return;
        if (resolvedLabelledBy) {
          node.setAttribute("aria-labelledby", resolvedLabelledBy);
          if (ariaLabel === undefined) node.removeAttribute("aria-label");
        } else {
          node.removeAttribute("aria-labelledby");
          node.setAttribute("aria-label", ariaLabel ?? "Dialog");
        }
        if (resolvedDescribedBy) {
          node.setAttribute("aria-describedby", resolvedDescribedBy);
        } else {
          node.removeAttribute("aria-describedby");
        }
      },
      [ariaLabel, resolvedDescribedBy, resolvedLabelledBy]
    );

    const handleCancel = React.useCallback(
      (event: OverlayDismissEvent) => {
        if (isEscapeDismissEvent(event)) {
          onEscapeKeyDown?.(event);
        } else if (event.currentTarget === event.target) {
          onInteractOutside?.(event);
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

    return (
      <Modal
        open={open}
        onCancel={handleCancel}
        afterOpenChange={afterOpenChange}
        centered
        width="calc(100% - 2rem)"
        footer={null}
        title={null}
        keyboard
        mask={{ enabled: true, closable: true, blur: true }}
        destroyOnHidden
        forceRender={forceMount}
        focusable={{ trap: true, focusTriggerAfterClose: true }}
        panelRef={setPanelRef}
        className={cn("max-w-[calc(100%-2rem)] sm:max-w-sm", className)}
        closable={
          showCloseButton
            ? {
                "aria-label": "Close dialog",
                closeIcon: <X aria-hidden="true" focusable="false" />,
              }
            : false
        }
        styles={{
          container: { padding: 0, overflow: "hidden" },
          body: { padding: 0 },
        }}
      >
        <div
          {...bodyProps}
          ref={setBodyRef}
          data-slot="dialog-content"
          className={cn(
            "relative grid gap-4 rounded-xl bg-popover p-4 text-sm text-popover-foreground outline-none",
            className
          )}
        >
          {decoratedChildren}
        </div>
      </Modal>
    );
  }
);

function DialogHeader({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      {...props}
      data-slot="dialog-header"
      className={cn("flex flex-col gap-2", className)}
    />
  );
}

export interface DialogFooterProps
  extends React.HTMLAttributes<HTMLDivElement> {
  showCloseButton?: boolean;
}

function DialogFooter({
  className,
  showCloseButton = false,
  children,
  ...props
}: DialogFooterProps) {
  return (
    <div
      {...props}
      data-slot="dialog-footer"
      className={cn(
        "-mx-4 -mb-4 flex flex-col-reverse gap-2 rounded-b-xl border-t bg-muted/50 p-4 sm:flex-row sm:justify-end",
        className
      )}
    >
      {children}
      {showCloseButton && (
        <DialogClose asChild>
          <AntButton>Close</AntButton>
        </DialogClose>
      )}
    </div>
  );
}

const DialogTitle = React.forwardRef<
  HTMLHeadingElement,
  React.HTMLAttributes<HTMLHeadingElement>
>(function DialogTitle({ className, ...props }, ref) {
  return (
    <h2
      {...props}
      ref={ref}
      data-slot="dialog-title"
      className={cn(
        "font-heading text-base leading-none font-medium",
        className
      )}
    />
  );
});

const DialogDescription = React.forwardRef<
  HTMLParagraphElement,
  React.HTMLAttributes<HTMLParagraphElement>
>(function DialogDescription({ className, ...props }, ref) {
  return (
    <p
      {...props}
      ref={ref}
      data-slot="dialog-description"
      className={cn(
        "text-sm text-muted-foreground *:[a]:underline *:[a]:underline-offset-3 *:[a]:hover:text-foreground",
        className
      )}
    />
  );
});

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
};
