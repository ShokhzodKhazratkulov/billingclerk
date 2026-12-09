"use client";

/**
 * antd migration plan §5 P0 / BD-8 — confirm() adapter over antd
 * `App.useApp().modal.confirm`, same public signature as
 * src/components/ui/confirm.tsx (28 importers, unchanged when they switch).
 *
 * ZERO SERVER IMPORTS (C-8): antd is browser-only; nothing here touches
 * db/with-org/qbo/pg.
 *
 * `App.useApp()` must be called from a component mounted under antd's
 * `<App>` (src/app/providers.tsx already wraps the whole route tree in
 * exactly one, per src/theme/single-config-provider.test.ts's sibling
 * single-mount invariant for ConfigProvider). Installed Ant 6.5.3's
 * ConfirmDialog makes its mask non-closable, while Cancel and Esc call
 * `onCancel`; the explicit options below pin that destructive-dialog behavior
 * across dependency updates.
 * `icon: null` suppresses antd's default warning-triangle icon so the dialog
 * reads as plain title+body+buttons, matching the house AlertDialog (which
 * has no icon).
 */
import * as React from "react";
import { App } from "antd";
import { applyConfirmPanelSemantics } from "@/components/kit/confirm-semantics";

type ConfirmOptions = {
  title?: string;
  /** Body/description content. */
  body?: React.ReactNode;
  /** Action button label. */
  confirmLabel?: string;
  /** Cancel button label. */
  cancelLabel?: string;
  /** Render the action button in the destructive style (default true — every
   *  current call site is a delete/revoke/remove). */
  destructive?: boolean;
};

type ConfirmFn = (opts?: ConfirmOptions) => Promise<boolean>;

const ConfirmContext = React.createContext<ConfirmFn | null>(null);

export function ConfirmProvider({ children }: { children: React.ReactNode }) {
  const { modal } = App.useApp();
  const idBase = React.useId();
  const nextDescriptionIdRef = React.useRef(0);
  const activeRef = React.useRef<{
    destroy: () => void;
    settle: (value: boolean) => void;
  } | null>(null);

  React.useEffect(
    () => () => {
      activeRef.current?.settle(false);
      activeRef.current?.destroy();
      activeRef.current = null;
    },
    []
  );

  const confirm = React.useCallback<ConfirmFn>(
    (o = {}) =>
      new Promise<boolean>((resolve) => {
        activeRef.current?.settle(false);
        activeRef.current?.destroy();
        activeRef.current = null;
        const descriptionId = `${idBase}-confirm-description-${
          ++nextDescriptionIdRef.current
        }`;
        let settled = false;
        // modal.confirm() closes itself after onOk/onCancel fire (no manual
        // destroy() needed) — this just resolves the promise exactly once,
        // mirroring the house adapter's single-settle-path contract.
        const settle = (value: boolean) => {
          if (settled) return;
          settled = true;
          if (activeRef.current?.settle === settle) activeRef.current = null;
          resolve(value);
        };

        const instance = modal.confirm({
          title: o.title ?? "Are you sure?",
          content: (
            <span id={descriptionId} style={{ overflowWrap: "anywhere" }}>
              {o.body ?? "This action cannot be undone."}
            </span>
          ),
          okText: o.confirmLabel ?? "Confirm",
          cancelText: o.cancelLabel ?? "Cancel",
          okType: o.destructive === false ? "primary" : "danger",
          // A destructive confirmation must not put keyboard focus on the
          // irreversible action by default.
          focusable: {
            autoFocusButton: "cancel",
            trap: true,
            focusTriggerAfterClose: true,
          },
          keyboard: true,
          mask: { enabled: true, closable: false },
          // Ant 6.5.3 exposes @rc-component/dialog's focus-trapped panel via
          // this ref. rc-dialog hardcodes role="dialog", so upgrade that same
          // node (rather than nesting another role) and describe it with the
          // actual confirmation consequence rendered above.
          panelRef: (node) =>
            applyConfirmPanelSemantics(node, descriptionId),
          icon: null,
          onOk: () => settle(true),
          onCancel: () => settle(false),
          // BD-21: confirm rides the global zIndexPopupBase (150, dialog =
          // base+10) — no per-call override.
        });
        activeRef.current = { destroy: instance.destroy, settle };
      }),
    [idBase, modal]
  );

  return <ConfirmContext.Provider value={confirm}>{children}</ConfirmContext.Provider>;
}

export function useConfirm(): ConfirmFn {
  const ctx = React.useContext(ConfirmContext);
  if (!ctx) {
    throw new Error("useConfirm must be used within a ConfirmProvider");
  }
  return ctx;
}
