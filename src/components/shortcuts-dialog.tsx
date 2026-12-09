"use client";

/**
 * Keyboard-shortcut cheatsheet, opened with "?" (Shift+/) from anywhere. Mounted
 * once in AppShell alongside the command palette. Self-contained: owns its open
 * state and the global "?" listener, which is ignored while the user is typing in
 * an input/textarea/contenteditable (so "?" in a search box still types a "?").
 *
 * a11y: a real Dialog (focus trap, Escape, focus return via the ui/dialog
 * primitive). The shortcut glyph is platform-correct (⌘ on Mac, Ctrl elsewhere),
 * resolved after mount so SSR stays Ctrl-stable and never mismatches.
 */
import { useEffect, useState, useSyncExternalStore } from "react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/kit/dialog";
import { modKeyGlyph } from "@/lib/platform";

const emptySubscribe = () => () => {};

/** True when focus is in a field where "?" is real text, not a shortcut. */
function isTypingTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || el.isContentEditable;
}

export function ShortcutsDialog() {
  const [open, setOpen] = useState(false);
  const mounted = useSyncExternalStore(emptySubscribe, () => true, () => false);
  const mod = mounted ? modKeyGlyph() : "Ctrl";

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // "?" is Shift+/ on a US layout; accept either the resolved key or the
      // physical slash with shift. Ignore while typing so search boxes keep "?".
      const isQuestion = e.key === "?" || (e.shiftKey && e.key === "/");
      if (isQuestion && !e.metaKey && !e.ctrlKey && !e.altKey && !isTypingTarget(e.target)) {
        e.preventDefault();
        setOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const SHORTCUTS: { keys: string; label: string }[] = [
    { keys: `${mod}K`, label: "Open command palette (search & actions)" },
    { keys: `${mod}B`, label: "Collapse / expand the sidebar" },
    { keys: "?", label: "Show this shortcuts cheatsheet" },
    { keys: "Esc", label: "Close a dialog, drawer, or the palette" },
  ];

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Keyboard shortcuts</DialogTitle>
          <DialogDescription>Work the app without the mouse.</DialogDescription>
        </DialogHeader>
        <ul className="flex flex-col gap-2 pt-1">
          {SHORTCUTS.map((s) => (
            <li key={s.label} className="flex items-center justify-between gap-4 text-sm">
              <span className="text-foreground/90">{s.label}</span>
              <kbd className="shrink-0 rounded border bg-muted px-2 py-0.5 font-mono text-xs text-muted-foreground tabular-nums">
                {s.keys}
              </kbd>
            </li>
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  );
}
