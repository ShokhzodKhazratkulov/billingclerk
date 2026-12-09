"use client";

import * as React from "react";

type TmaToastTone = "neutral" | "success" | "warning" | "error";

interface TmaToastMessage {
  id: number;
  message: string;
  tone: TmaToastTone;
}

type TmaToastListener = (message: TmaToastMessage | null) => void;

let nextToastId = 0;
const listeners = new Set<TmaToastListener>();

function publish(message: string, tone: TmaToastTone): void {
  const value = { id: ++nextToastId, message, tone };
  for (const listener of listeners) listener(value);
}

interface TmaToastApi {
  (message: string): void;
  success(message: string): void;
  warning(message: string): void;
  error(message: string): void;
}

export const tmaToast = Object.assign(
  (message: string) => publish(message, "neutral"),
  {
    success: (message: string) => publish(message, "success"),
    warning: (message: string) => publish(message, "warning"),
    error: (message: string) => publish(message, "error"),
  }
) as TmaToastApi;

const TONE_CLASSES: Record<TmaToastTone, string> = {
  neutral: "border-[var(--tma-separator)] bg-[var(--tma-section-bg)] text-[var(--tma-text)]",
  success:
    "border-[rgb(var(--tma-color-success-solid)/.55)] bg-[var(--tma-success-soft)] text-[var(--tma-chip-success-text)]",
  warning:
    "border-[rgb(var(--tma-color-warning-solid)/.55)] bg-[var(--warning-bg)] text-[var(--warning)]",
  error:
    "border-[rgb(var(--tma-color-danger-solid)/.55)] bg-[var(--tma-danger-soft)] text-[var(--tma-chip-danger-text)]",
};

/** Native, portable feedback surface for the Telegram Mini App carve-out. */
export function TmaToastViewport() {
  const [current, setCurrent] = React.useState<TmaToastMessage | null>(null);

  React.useEffect(() => {
    const listener: TmaToastListener = (message) => setCurrent(message);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);

  React.useEffect(() => {
    if (!current) return;
    const timer = window.setTimeout(() => setCurrent(null), 3_500);
    return () => window.clearTimeout(timer);
  }, [current]);

  if (!current) return null;

  return (
    <div
      key={current.id}
      className={`pointer-events-none fixed inset-x-4 top-[calc(var(--tma-safe-top,0px)+12px)] z-[120] mx-auto max-w-[var(--tma-content-max)] rounded-[var(--tma-radius-control)] border px-4 py-3 text-sm font-semibold shadow-[var(--tma-shadow-soft)] ${TONE_CLASSES[current.tone]}`}
      role={current.tone === "error" ? "alert" : "status"}
      aria-live={current.tone === "error" ? "assertive" : "polite"}
    >
      {current.message}
    </div>
  );
}
