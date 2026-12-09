"use client";

/**
 * Application toast seam backed by the single root Ant Design `<App>`.
 *
 * The exported callable mirrors the small Sonner surface BillingClerk uses,
 * including duration and one action button. `useAntdToastBackend()` is mounted
 * once beneath `<App>` in providers.tsx so calls from Query callbacks and other
 * modules still consume the root theme/context rather than Ant's context-free
 * static API (C-8 / migration plan BD-7).
 */
import * as React from "react";
import { App, Button as AntdButton } from "antd";
import type { useAppProps as AppInstance } from "antd/es/app/context";

type ToastMessage = React.ReactNode | (() => React.ReactNode);

export interface ToastAction {
  label: React.ReactNode;
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
}

export interface ToastOptions {
  /** Secondary body copy. */
  description?: ToastMessage;
  /** Optional one-click recovery/undo action. */
  action?: ToastAction | React.ReactNode;
  /** Display duration in milliseconds, matching the retired Sonner contract. */
  duration?: number;
  id?: string | number;
}

type ToastKind = "base" | "success" | "error" | "info" | "warning" | "message";

interface ToastBackend {
  show: (kind: ToastKind, message: ToastMessage, options?: ToastOptions) => React.Key;
}

let sequence = 0;
let capturedApp: AppInstance | null = null;

const unavailableBackend: ToastBackend = {
  show: (_kind, _message, options) => options?.id ?? `bc-toast-pending-${++sequence}`,
};

let activeBackend: ToastBackend = unavailableBackend;

function resolveNode(value: ToastMessage | undefined): React.ReactNode {
  return typeof value === "function" ? value() : value;
}

function isToastAction(value: ToastOptions["action"]): value is ToastAction {
  return Boolean(
    value &&
      typeof value === "object" &&
      "label" in value &&
      "onClick" in value &&
      typeof value.onClick === "function"
  );
}

export function createAntdToastBackend(app: AppInstance): ToastBackend {
  return {
    show(kind, message, options) {
      const key = options?.id ?? `bc-toast-${++sequence}`;
      const action = options?.action;
      const actions = isToastAction(action)
        ? React.createElement(
            AntdButton,
            {
              type: "link",
              size: "small",
              onClick: (event: React.MouseEvent<HTMLButtonElement>) => {
                action.onClick(event);
                app.notification.destroy(key);
              },
            },
            action.label
          )
        : action;
      const args = {
        key,
        title: resolveNode(message),
        description: resolveNode(options?.description),
        actions,
        duration: options?.duration === undefined ? 4 : options.duration / 1000,
        placement: "bottomRight" as const,
        role: kind === "error" ? ("alert" as const) : ("status" as const),
        showProgress: true,
        pauseOnHover: Boolean(actions) || kind === "error" || kind === "warning",
      };

      if (kind === "success" || kind === "error" || kind === "info" || kind === "warning") {
        app.notification[kind](args);
      } else {
        app.notification.open(args);
      }
      return key;
    },
  };
}

/** Mount exactly once below Ant's root `<App>`. */
export function useAntdToastBackend(): void {
  const app = App.useApp();
  React.useEffect(() => {
    capturedApp = app;
    activeBackend = createAntdToastBackend(app);
    return () => {
      if (capturedApp === app) {
        capturedApp = null;
        activeBackend = unavailableBackend;
      }
    };
  }, [app]);
}

/** Compatibility hook retained for focused tests and non-React harnesses. */
export function captureAntdAppInstance(app: AppInstance): void {
  capturedApp = app;
  activeBackend = createAntdToastBackend(app);
}

export function getCapturedAntdApp(): AppInstance | null {
  return capturedApp;
}

export function setToastBackend(backend: ToastBackend): void {
  activeBackend = backend;
}

export function resetToastBackendForTests(): void {
  capturedApp = null;
  activeBackend = unavailableBackend;
}

function toastFn(message: ToastMessage, options?: ToastOptions): React.Key {
  return activeBackend.show("base", message, options);
}

toastFn.success = (message: ToastMessage, options?: ToastOptions) =>
  activeBackend.show("success", message, options);
toastFn.error = (message: ToastMessage, options?: ToastOptions) =>
  activeBackend.show("error", message, options);
toastFn.info = (message: ToastMessage, options?: ToastOptions) =>
  activeBackend.show("info", message, options);
toastFn.warning = (message: ToastMessage, options?: ToastOptions) =>
  activeBackend.show("warning", message, options);
toastFn.message = (message: ToastMessage, options?: ToastOptions) =>
  activeBackend.show("message", message, options);

export const toast = toastFn;

export type { ToastBackend, ToastMessage };
