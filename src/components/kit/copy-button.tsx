"use client";

/**
 * Small reusable copy-to-clipboard affordance for identifiers (load numbers,
 * invoice numbers, …). Ghost icon button + tooltip. AppShell wraps every route
 * in the app shell, so this relies on that ambient provider
 * rather than nesting its own. Pure/client-safe: only kit UI + Ant App + the icon adapter
 * imports, nothing from db/with-org/qbo (C-8).
 */
import * as React from "react";
import { Copy, Check } from "@/components/kit/icons";
import { toast } from "@/components/kit/toast";

import { Button } from "@/components/kit/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/kit/tooltip";

const COPIED_RESET_MS = 1200;

export function CopyButton({
  value,
  label,
  className,
  size = "icon-xs",
}: {
  value: string;
  label?: string;
  className?: string;
  size?: "icon-xs" | "icon-sm";
}) {
  const [copied, setCopied] = React.useState(false);
  const resetTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  React.useEffect(() => () => {
    if (resetTimer.current) clearTimeout(resetTimer.current);
  }, []);

  // Don't take focus on click. The button lives inside row/card cells AND the
  // load drawer (a Radix Dialog). If a click focused it, its Radix Tooltip would
  // open, and the Tooltip's Escape handler swallows the FIRST Escape — so
  // pressing Escape would dismiss the tooltip instead of closing the drawer.
  // preventDefault on mousedown keeps focus where it was; keyboard users can
  // still Tab to it and activate with Enter/Space.
  const handleMouseDown = (e: React.MouseEvent) => e.preventDefault();

  const handleClick = async (e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      if (!navigator.clipboard) throw new Error("Clipboard API unavailable");
      await navigator.clipboard.writeText(value);
      setCopied(true);
      toast.success("Copied");
      if (resetTimer.current) clearTimeout(resetTimer.current);
      resetTimer.current = setTimeout(() => setCopied(false), COPIED_RESET_MS);
    } catch {
      toast.error("Couldn't copy");
    }
  };

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size={size}
          className={className}
          aria-label={label ?? (`Copy ${value || ""}`.trim() || "Copy")}
          onMouseDown={handleMouseDown}
          onClick={handleClick}
        >
          {copied ? <Check /> : <Copy />}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{copied ? "Copied" : "Copy"}</TooltipContent>
    </Tooltip>
  );
}
