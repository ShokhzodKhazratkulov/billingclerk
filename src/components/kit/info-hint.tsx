"use client";

import * as React from "react";
import { Button, Modal } from "antd";
import { Info } from "@/components/kit/icons";
import { cn } from "@/lib/utils";

/**
 * InfoHint — a small ⓘ button that opens a plain-English popover explaining what a
 * dashboard card measures and why it matters. Built for the non-data-literate
 * car-haul owner: every metric card carries one so "what am I looking at + so
 * what" is one click away, without adding permanent density.
 *
 * Copy is a { what, why } pair (see dashboard-hints.ts). A named Ant Modal is
 * used instead of Popover because Ant Popover is semantically a tooltip and
 * cannot contain interactive/dismissible content. Click-to-open works for
 * keyboard and touch; Modal owns focus, Escape, and focus restoration.
 */
export function InfoHint({
  what,
  why,
  label,
  className,
}: {
  /** One plain sentence: what this number/chart measures. */
  what: string;
  /** One plain sentence: why it matters / what to do about it. */
  why: string;
  /** Accessible label for the trigger, e.g. the card title ("Outstanding AR"). */
  label: string;
  className?: string;
}) {
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <Button
        htmlType="button"
        type="text"
        size="small"
        aria-label={`What is ${label}?`}
        // stopPropagation: many cards are themselves clickable (drill-down); the
        // ⓘ must open its popover without also triggering the card's onClick.
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={(event) => {
          event.stopPropagation();
          setOpen(true);
        }}
        className={cn(
          "inline-flex items-center justify-center rounded-full text-muted-foreground hover:text-foreground focus-visible:text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring transition-colors cursor-help",
          className
        )}
      >
        <Info className="w-3.5 h-3.5" weight="bold" />
      </Button>
      <Modal
        open={open}
        onCancel={(event) => {
          event.stopPropagation();
          setOpen(false);
        }}
        title={label}
        footer={null}
        width={360}
        destroyOnHidden
      >
        <div onClickCapture={(event) => event.stopPropagation()}>
          <p className="text-xs text-foreground leading-relaxed">
            <span className="font-semibold">What: </span>
            {what}
          </p>
          <p className="text-xs text-muted-foreground leading-relaxed mt-2">
            <span className="font-semibold text-foreground">Why: </span>
            {why}
          </p>
        </div>
      </Modal>
    </>
  );
}
