"use client";

/**
 * Destructive confirmation compatibility adapter over Ant Design 6 Modal.
 * Ant owns portal/mask/focus containment/restoration and dismissal. The panel
 * role is upgraded to `alertdialog`, its title/description are wired by id,
 * and Cancel receives initial focus per the alert-dialog accessibility
 * pattern. No nested ConfigProvider is mounted here.
 */
import * as React from "react";
import { Modal } from "antd";

import { Button, type KitButtonProps } from "@/components/kit/button";
import {
  CompoundControl,
  decorateSemanticSlots,
  inspectSemanticSlot,
  isEscapeDismissEvent,
  type CompoundControlProps,
  type OverlayDismissEvent,
  type OverlayOpenState,
  type OverlayRootProps,
  useOverlayOpenState,
} from "@/components/kit/dialog";
import { cn } from "@/lib/utils";

const AlertDialogContext = React.createContext<OverlayOpenState | null>(null);

interface AlertDialogChildProps {
  autoFocus?: boolean;
  children?: React.ReactNode;
  "data-alert-dialog-autofocus"?: string;
}

/** Marks explicit consumer autofocus props so they remain discoverable after
 * React performs client-side autofocus without retaining the DOM attribute. */
function decorateExplicitAutoFocus(
  children: React.ReactNode
): React.ReactNode {
  const visit = (child: React.ReactNode): React.ReactNode => {
    if (!React.isValidElement<AlertDialogChildProps>(child)) return child;

    const nextProps: AlertDialogChildProps = {};
    if (child.props.autoFocus === true) {
      nextProps["data-alert-dialog-autofocus"] = "";
    }
    if (child.props.children !== undefined) {
      nextProps.children = React.Children.map(child.props.children, visit);
    }

    return child.props.autoFocus === true || child.props.children !== undefined
      ? React.cloneElement(child, nextProps)
      : child;
  };

  return React.Children.map(children, visit);
}

function useAlertDialogContext(component: string): OverlayOpenState {
  const context = React.useContext(AlertDialogContext);
  if (!context) throw new Error(`${component} must be used within AlertDialog`);
  return context;
}

function AlertDialog({ children, ...stateProps }: OverlayRootProps) {
  const state = useOverlayOpenState(stateProps);
  return (
    <AlertDialogContext.Provider value={state}>
      {children}
    </AlertDialogContext.Provider>
  );
}

function AlertDialogTrigger(props: CompoundControlProps) {
  const { requestOpen } = useAlertDialogContext("AlertDialogTrigger");
  return (
    <CompoundControl
      {...props}
      action={() => requestOpen(true)}
      slot="alert-dialog-trigger"
    />
  );
}

interface AlertDialogPortalProps {
  children?: React.ReactNode;
  container?: HTMLElement | null;
  forceMount?: boolean;
}

function AlertDialogPortal({ children }: AlertDialogPortalProps) {
  return <>{children}</>;
}

type AlertDialogOverlayProps = React.HTMLAttributes<HTMLDivElement> & {
  forceMount?: boolean;
};

function AlertDialogOverlay(props: AlertDialogOverlayProps) {
  void props;
  return null;
}

export interface AlertDialogContentProps
  extends Omit<React.HTMLAttributes<HTMLDivElement>, "title"> {
  size?: "default" | "sm";
  forceMount?: boolean;
  onEscapeKeyDown?: (event: React.KeyboardEvent<HTMLElement>) => void;
  onInteractOutside?: (event: React.MouseEvent<HTMLElement>) => void;
  afterOpenChange?: (open: boolean) => void;
}

const AlertDialogContent = React.forwardRef<
  HTMLDivElement,
  AlertDialogContentProps
>(function AlertDialogContent(
  {
    className,
    children,
    size = "default",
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
  const { open, requestOpen } = useAlertDialogContext("AlertDialogContent");
  const panelRef = React.useRef<HTMLDivElement | null>(null);
  const generatedTitleId = React.useId();
  const generatedDescriptionId = React.useId();
  const title = inspectSemanticSlot(children, AlertDialogTitle);
  const description = inspectSemanticSlot(children, AlertDialogDescription);
  const titleId = title.id ?? generatedTitleId;
  const descriptionId = description.id ?? generatedDescriptionId;
  const resolvedLabelledBy =
    ariaLabelledBy ?? (title.found ? titleId : undefined);
  const resolvedDescribedBy =
    ariaDescribedBy ?? (description.found ? descriptionId : undefined);
  const decoratedChildren = decorateExplicitAutoFocus(
    decorateSemanticSlots(children, [
      { component: AlertDialogTitle, id: titleId },
      { component: AlertDialogDescription, id: descriptionId },
    ])
  );

  const focusInitialControl = React.useCallback(() => {
    const panel = panelRef.current;
    if (!panel) return;

    // Honor a consumer's explicit initial target before the adapter's safe
    // Cancel fallback (AlertDialogCancel itself defaults autoFocus to true).
    const target =
      panel.querySelector<HTMLElement>(
        '[data-alert-dialog-autofocus]:not([data-slot="alert-dialog-cancel"]):not([disabled])'
      ) ??
      panel.querySelector<HTMLElement>(
        '[data-slot="alert-dialog-cancel"]:not([disabled])'
      );
    target?.focus({ preventScroll: true });
  }, []);

  const setPanelRef = React.useCallback(
    (node: HTMLDivElement | null) => {
      panelRef.current = node;
      if (!node) return;

      // @rc-component/dialog hardcodes role="dialog". Ant exposes the panel
      // ref, so upgrade the same focus-trapped node instead of nesting roles.
      node.setAttribute("role", "alertdialog");
      if (resolvedLabelledBy) {
        node.setAttribute("aria-labelledby", resolvedLabelledBy);
        if (ariaLabel === undefined) node.removeAttribute("aria-label");
      } else {
        node.removeAttribute("aria-labelledby");
        node.setAttribute("aria-label", ariaLabel ?? "Confirmation dialog");
      }
      if (resolvedDescribedBy) {
        node.setAttribute("aria-describedby", resolvedDescribedBy);
      } else {
        node.removeAttribute("aria-describedby");
      }
    },
    [ariaLabel, resolvedDescribedBy, resolvedLabelledBy]
  );

  React.useEffect(() => {
    if (open) focusInitialControl();
  }, [focusInitialControl, open]);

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

  const handleAfterOpenChange = React.useCallback(
    (nextOpen: boolean) => {
      if (nextOpen) focusInitialControl();
      afterOpenChange?.(nextOpen);
    },
    [afterOpenChange, focusInitialControl]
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
      afterOpenChange={handleAfterOpenChange}
      centered
      width="calc(100% - 2rem)"
      footer={null}
      title={null}
      closable={false}
      keyboard
      mask={{ enabled: true, closable: false, blur: true }}
      destroyOnHidden
      forceRender={forceMount}
      focusable={{ trap: true, focusTriggerAfterClose: true }}
      panelRef={setPanelRef}
      className={cn(
        "max-w-[calc(100%-2rem)] max-w-xs",
        size === "default" && "sm:max-w-sm",
        className
      )}
      styles={{
        container: { padding: 0, overflow: "hidden" },
        body: { padding: 0 },
      }}
    >
      <div
        {...bodyProps}
        ref={setBodyRef}
        data-slot="alert-dialog-content"
        data-size={size}
        className={cn(
          "group/alert-dialog-content grid gap-4 rounded-xl bg-popover p-4 text-popover-foreground outline-none",
          className
        )}
      >
        {decoratedChildren}
      </div>
    </Modal>
  );
});

function AlertDialogHeader({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      {...props}
      data-slot="alert-dialog-header"
      className={cn(
        "grid grid-rows-[auto_1fr] place-items-center gap-1.5 text-center has-data-[slot=alert-dialog-media]:grid-rows-[auto_auto_1fr] has-data-[slot=alert-dialog-media]:gap-x-4 sm:group-data-[size=default]/alert-dialog-content:place-items-start sm:group-data-[size=default]/alert-dialog-content:text-left sm:group-data-[size=default]/alert-dialog-content:has-data-[slot=alert-dialog-media]:grid-rows-[auto_1fr]",
        className
      )}
    />
  );
}

function AlertDialogFooter({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      {...props}
      data-slot="alert-dialog-footer"
      className={cn(
        "-mx-4 -mb-4 flex flex-col-reverse gap-2 rounded-b-xl border-t bg-muted/50 p-4 group-data-[size=sm]/alert-dialog-content:grid group-data-[size=sm]/alert-dialog-content:grid-cols-2 sm:flex-row sm:justify-end",
        className
      )}
    />
  );
}

function AlertDialogMedia({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      {...props}
      data-slot="alert-dialog-media"
      className={cn(
        "mb-2 inline-flex size-10 items-center justify-center rounded-md bg-muted sm:group-data-[size=default]/alert-dialog-content:row-span-2 *:[svg:not([class*='size-'])]:size-6",
        className
      )}
    />
  );
}

const AlertDialogTitle = React.forwardRef<
  HTMLHeadingElement,
  React.HTMLAttributes<HTMLHeadingElement>
>(function AlertDialogTitle({ className, ...props }, ref) {
  return (
    <h2
      {...props}
      ref={ref}
      data-slot="alert-dialog-title"
      className={cn(
        "font-heading text-base font-medium sm:group-data-[size=default]/alert-dialog-content:group-has-data-[slot=alert-dialog-media]/alert-dialog-content:col-start-2",
        className
      )}
    />
  );
});

const AlertDialogDescription = React.forwardRef<
  HTMLParagraphElement,
  React.HTMLAttributes<HTMLParagraphElement>
>(function AlertDialogDescription({ className, ...props }, ref) {
  return (
    <p
      {...props}
      ref={ref}
      data-slot="alert-dialog-description"
      className={cn(
        "text-sm text-balance text-muted-foreground md:text-pretty *:[a]:underline *:[a]:underline-offset-3 *:[a]:hover:text-foreground",
        className
      )}
    />
  );
});

type AlertDialogButtonProps = KitButtonProps;

const AlertDialogAction = React.forwardRef<
  HTMLButtonElement | HTMLAnchorElement,
  AlertDialogButtonProps
>(function AlertDialogAction(
  { variant = "default", size = "default", onClick, ...props },
  ref
) {
  const { requestOpen } = useAlertDialogContext("AlertDialogAction");
  const handleClick: NonNullable<KitButtonProps["onClick"]> = (event) => {
    onClick?.(event);
    if (!event.defaultPrevented) requestOpen(false);
  };

  return (
    <Button
      {...props}
      ref={ref}
      data-slot="alert-dialog-action"
      variant={variant}
      size={size}
      onClick={handleClick}
    />
  );
});

const AlertDialogCancel = React.forwardRef<
  HTMLButtonElement | HTMLAnchorElement,
  AlertDialogButtonProps
>(function AlertDialogCancel(
  {
    variant = "outline",
    size = "default",
    autoFocus = true,
    onClick,
    ...props
  },
  ref
) {
  const { requestOpen } = useAlertDialogContext("AlertDialogCancel");
  const handleClick: NonNullable<KitButtonProps["onClick"]> = (event) => {
    onClick?.(event);
    if (!event.defaultPrevented) requestOpen(false);
  };

  return (
    <Button
      {...props}
      ref={ref}
      data-slot="alert-dialog-cancel"
      variant={variant}
      size={size}
      autoFocus={autoFocus}
      onClick={handleClick}
    />
  );
});

export {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogMedia,
  AlertDialogOverlay,
  AlertDialogPortal,
  AlertDialogTitle,
  AlertDialogTrigger,
};
