"use client";

/**
 * The SINGLE ingestion surface for the whole app. One unified capture sidebar
 * (drop a file / paste ⌘V / type / manual) + one "New Load" button, lifted out of
 * the old per-page copies (page.tsx, billing-view, dispatch-board each had their
 * own — two of them stale 2-tab versions). NewLoadAction is rendered ONCE in
 * AppShell, so every route shares exactly one button + one sidebar.
 *
 * Self-contained: owns its open state, its driver list (useDrivers), and the save
 * (useCreateLoad). useCreateLoad invalidates ['loads'] on success, so every page's
 * useLoads refetches — no prop drilling, no per-page wiring.
 *
 * Money is integer CENTS (AGENTS.md); the form sends DOLLAR strings and the API
 * converts at its boundary.
 *
 * This file is the thin composition root: it owns all sidebar state/effects and
 * renders the portal shell, delegating the capture surface and the review form to
 * src/components/ingestion/*.
 */
import React, { useState, useEffect, useRef } from "react";
import { Plus } from "@/components/kit/icons";
import { Button } from "@/components/kit/button";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/kit/sheet";
import { formatDateUTC } from "@/lib/date-utils";
import { toast } from "@/components/kit/toast";
import { useDrivers, useCustomers, useCreateLoad, type Customer, type Driver, type CreateLoadInput } from "@/lib/hooks/use-loads";
import type { ParsedDocument } from "@/lib/validation";
import { useConfirm } from "@/components/kit/confirm";
import { CapturePanel } from "@/components/ingestion/capture-panel";
import { LoadReviewForm } from "@/components/ingestion/load-review-form";
import { SourcePreview, type LocalLoadSource } from "@/components/ingestion/source-preview";
import {
  announceNewLoadCancelled,
  announceNewLoadCreated,
  NEW_LOAD_EVENT,
} from "@/lib/new-load-event";
import { availableDuplicateDriverId, type NewLoadPrefill } from "@/lib/duplicate-load";

/**
 * The one New-Load entry point: a button + the unified sidebar, fully
 * self-contained. Drop this once in AppShell. `variant` lets a caller render a
 * compact icon-only button (e.g. a collapsed rail) vs the full labeled button.
 */
/** Custom-event name the command palette (and any other surface) dispatches to
 *  open the one shared New-Load sidebar. NewLoadAction is a singleton in AppShell,
 *  so a window event is the simplest cross-component trigger without lifting state
 *  or a store — and unlike a URL param, it fires reliably on the same route. */
export { NEW_LOAD_EVENT } from "@/lib/new-load-event";

export function NewLoadAction() {
  const [isOpen, setIsOpen] = useState(false);
  const [duplicatePrefill, setDuplicatePrefill] = useState<NewLoadPrefill | null>(null);
  // Open from anywhere (command palette "Create load") via a window event.
  useEffect(() => {
    const open = (event: Event) => {
      setDuplicatePrefill((event as CustomEvent<NewLoadPrefill | undefined>).detail ?? null);
      setIsOpen(true);
    };
    window.addEventListener(NEW_LOAD_EVENT, open);
    return () => window.removeEventListener(NEW_LOAD_EVENT, open);
  }, []);
  const { data: drivers = [] } = useDrivers();
  // The seeded broker directory backs the customer-name autocomplete: the
  // dispatcher picks an existing broker instead of free-typing a new spelling,
  // so we stop forking one broker into two Customer rows at the source.
  // NOT gated on isOpen: gating would skip the mount fetch, leaving the datalist
  // empty for up to staleTime (30s) on the FIRST New-Load of a cold session — the
  // exact empty-list bug the useDrivers hook's doc warns about. Ungated + the 30s
  // staleTime means it's fetched once and cached across opens. Memoized so the
  // always-mounted NewLoadAction doesn't rebuild a 382-element array every render.
  const { data: customers = [] } = useCustomers();
  const createLoad = useCreateLoad({
    onSuccess: (load) => {
      setIsOpen(false);
      setDuplicatePrefill(null);
      announceNewLoadCreated(load.id);
      toast.success("Load added.");
    },
    onError: (e) => toast.error(e.message),
  });

  return (
    <>
      <Button
        onClick={() => { setDuplicatePrefill(null); setIsOpen(true); }}
        aria-label="New Load"
        className="h-11 w-11 shrink-0 gap-3 rounded-lg p-0 sm:w-auto sm:px-5"
      >
        <Plus className="w-4 h-4" weight="bold" />
        <span className="hidden sm:inline">New Load</span>
      </Button>
      <IngestionSidebar
        isOpen={isOpen}
        onClose={() => {
          setIsOpen(false);
          setDuplicatePrefill(null);
          announceNewLoadCancelled();
        }}
        onSave={(data) => createLoad.mutate(data)}
        isSaving={createLoad.isPending}
        drivers={drivers}
        customers={customers}
        prefill={duplicatePrefill ? { driverId: availableDuplicateDriverId(duplicatePrefill.driverId, drivers) } : undefined}
        initialData={duplicatePrefill?.aiData}
        tripLocationReceipts={duplicatePrefill?.tripLocationReceipts}
      />
    </>
  );
}

export const IngestionSidebar = ({ isOpen, onClose, onSave, isSaving = false, drivers, customers = [], prefill, initialData, tripLocationReceipts }: {
  isOpen: boolean;
  onClose: () => void;
  /** Receives the full create payload (form fields + financials in DOLLAR
   *  strings — the API converts to cents at its boundary). */
  onSave: (data: CreateLoadInput) => void;
  /** Whether the create-load mutation is in flight — drives the submit
   *  button's pending state so a double-click can't fire a duplicate create. */
  isSaving?: boolean;
  drivers: Driver[];
  customers?: Customer[];
  /** Week-Board quick-add prefill: pre-scopes the form to a driver and/or a
   *  pickup day (YYYY-MM-DD, sent as `pickupDate` on the create payload).
   *  Captured ONCE when the sidebar opens; cleared by the reset-on-close. */
  prefill?: { driverId?: string; pickupDate?: string };
  /** Duplicate-load seed. It opens directly in manual review with no document linkage. */
  initialData?: ParsedDocument;
  /** Permanent Mapbox receipts carried by Trip candidate promotion only. */
  tripLocationReceipts?: { pickup: string; delivery: string };
}) => {
  const confirm = useConfirm();
  // One capture surface, no mode tabs. The user drops a file, pastes, or types —
  // we route by GESTURE/payload kind, never by a mode they pick. State: aiData
  // (parse result) + manualMode (user chose to type it by hand) + isDragging
  // (drag-over affordance). The capture card shows when !aiData && !manualMode;
  // the review form shows when aiData || manualMode.
  const [manualMode, setManualMode] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [aiData, setAiData] = useState<ParsedDocument | null>(null);
  // The raw dispatch text the user pastes/types, parsed through the SAME
  // /api/upload → parseDocument pipeline as a file (sent as text/plain).
  const [pasteText, setPasteText] = useState("");
  // The Week-Board prefill CAPTURED at open (not read live off the prop, so
  // parent re-renders can't mutate it mid-session). Drives the "Scheduling:"
  // header line and is handed to the form as its `prefill` (driver + pickup day).
  const [activePrefill, setActivePrefill] = useState<{ driverId?: string; pickupDate?: string } | null>(null);
  const prefillSeeded = useRef(false);
  const [sourceDocumentKey, setSourceDocumentKey] = useState<string | null>(null);
  const [localSource, setLocalSource] = useState<LocalLoadSource | null>(null);
  useEffect(() => () => { if (localSource) URL.revokeObjectURL(localSource.url); }, [localSource]);
  const [contentHash, setContentHash] = useState<string | null>(null);
  // The form (react-hook-form) OWNS all field state now — customerName, grossRate,
  // driverPay, paymentTerms, driver pick, blocked-broker banner, terms autofill,
  // and the settlement-split preview all live in load-review-form.tsx. The sidebar
  // only tracks whether that form is dirty, to guard a close that would discard
  // unsaved edits. (Was: ~10 lifted useState values + an OCR-seed effect here.)
  const [isFormDirty, setIsFormDirty] = useState(false);
  // Monotonic parse token. parsePayload awaits /api/upload with no cancellation;
  // the component instance is permanently mounted (only its JSX is gated), so a
  // fetch that resolves AFTER the sidebar closed (or after a newer parse started)
  // would otherwise setAiData/setContentHash on the hidden instance — resurfacing
  // a stale doc + stale contentHash on the NEXT open, which the
  // @@unique([orgId,contentHash]) dedupe then rejects as a duplicate. We stamp the
  // token at call time and drop any result whose token is no longer current
  // (bumped on close and on start-over). Effectively an AbortController for state.
  const parseToken = useRef(0);

  // Capture the Week-Board prefill when the sidebar OPENS: it drives the header's
  // "Scheduling:" line and is handed to the form as its `prefill` (the form seeds
  // its own driver + pickup-date fields off it in defaultsFrom, a parsed doc's own
  // values still winning). The ref guards against re-capturing on prop-identity
  // churn while open (a parent re-render must not reset a driver the dispatcher
  // re-picked); the reset-on-close effect clears it, so a prefill can never leak
  // into the NEXT plain "New Load".
  useEffect(() => {
    if (!isOpen) { prefillSeeded.current = false; return; }
    if (prefillSeeded.current || (!prefill && !initialData)) return;
    prefillSeeded.current = true;
    if (prefill) setActivePrefill(prefill);
    if (initialData) setAiData(initialData);
  }, [isOpen, prefill, initialData]);

  // Reset ALL parse-derived state when the sidebar closes. The component instance
  // is mounted permanently (only its JSX is gated by isOpen), so without this the
  // useState survived close→reopen: a second load would re-submit the FIRST doc's
  // contentHash + sourceDocumentKey, and the @@unique([orgId,contentHash]) dedupe
  // would reject it as a duplicate — a stale-state poisoning the next load. Clearing
  // on close makes each open a clean slate.
  useEffect(() => {
    if (!isOpen) {
      // Invalidate any in-flight parse so its late resolve can't repopulate this
      // (permanently mounted) instance and leak a stale doc into the next open.
      parseToken.current++;
      setIsLoading(false);
      setAiData(null);
      setSourceDocumentKey(null);
      setLocalSource(null);
      setContentHash(null);
      setPasteText("");
      setActivePrefill(null);
      setManualMode(false);
      setIsDragging(false);
      // The form unmounts on close (its JSX is gated by aiData||manualMode, both
      // cleared above), so RHF's dirty state is torn down with it; reset our mirror
      // too so the NEXT open starts pristine and the dirty-close guard is armed fresh.
      setIsFormDirty(false);
      // Clear the file input's value too, or re-selecting the SAME file after a
      // reset won't fire onChange (the browser sees an unchanged value).
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }, [isOpen]);

  // Stop a stray file dropped OUTSIDE the capture card from making the browser
  // navigate to / open that file (the default for a drop anywhere on the page).
  // Active only while the sidebar is open.
  useEffect(() => {
    if (!isOpen) return;
    const prevent = (e: DragEvent) => e.preventDefault();
    window.addEventListener("dragover", prevent);
    window.addEventListener("drop", prevent);
    return () => {
      window.removeEventListener("dragover", prevent);
      window.removeEventListener("drop", prevent);
    };
  }, [isOpen]);

  // ONE parse path for any payload (file or text/plain blob) → /api/upload →
  // aiData → the review form. Drop, paste-image, the file picker, and Parse-text
  // all funnel through here so there's a single place res.ok/error is handled.
  const parsePayload = async (blob: Blob | File, filename: string, failMsg: string) => {
    const token = ++parseToken.current;
    // A parse belonging to the current, still-open session. If the sidebar closed
    // or a newer parse began while this fetch was in flight, token is stale and we
    // must not touch state — the close/start-over already cleared it.
    const isCurrent = () => parseToken.current === token;
    setIsLoading(true);
    const formData = new FormData();
    formData.append("file", blob, filename);
    try {
      const res = await fetch("/api/upload", { method: "POST", body: formData });
      const { data, error, message, documentKey, contentHash: hash } = await res.json();
      if (!isCurrent()) return; // sidebar closed / superseded mid-flight — drop it
      if (error) throw new Error(error);
      setAiData(data);
      setLocalSource({ blob, filename, url: URL.createObjectURL(blob) });
      setSourceDocumentKey(documentKey || null);
      setContentHash(hash || null);
      if (data?.needsReview === true) {
        toast.warning(message || "Some parsed details need review before saving.");
      }
    } catch {
      if (isCurrent()) toast.error(failMsg);
    } finally {
      if (isCurrent()) setIsLoading(false);
    }
  };

  /** Parse a dropped/picked/pasted FILE (PDF or image). */
  const parseFile = (file: File) => parsePayload(file, file.name, "Parsing failed. Try entering it manually.");

  /** The hidden <input type=file> onChange — the accessible/keyboard backbone. */
  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) parseFile(file);
  };

  /** Parse the typed/pasted TEXT as a text/plain blob (same endpoint, text part). */
  const handleTextParse = () => {
    const text = pasteText.trim();
    if (text.length < 10) {
      toast.error("Paste a bit more dispatch detail to parse.");
      return;
    }
    parsePayload(new Blob([text], { type: "text/plain" }), "pasted-load.txt", "Couldn't parse that text. Try entering it manually.");
  };

  // DROP onto the capture card: a dropped FILE parses immediately; dropped TEXT
  // lands in the textarea (the user then hits Parse — we don't auto-fire on a
  // dragged text selection). Routing is by payload kind, never a mode the user picks.
  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) { parseFile(file); return; }
    const text = e.dataTransfer.getData("text/plain");
    if (text) setPasteText(text);
  };

  // PASTE (⌘/Ctrl+V) onto the capture card: a pasted IMAGE/file (e.g. a rate-con
  // screenshot) parses as a file; otherwise the pasted text fills the textarea.
  // Prefer the FILE when both are present — a screenshot is the intent here.
  const handlePaste = (e: React.ClipboardEvent) => {
    const items = e.clipboardData?.items;
    if (items) {
      for (const it of items) {
        if (it.kind === "file") {
          const f = it.getAsFile();
          if (f) { e.preventDefault(); parseFile(f); return; }
        }
      }
    }
    // If the paste landed in the textarea itself, let the browser insert it
    // natively (identity check, not tagName — robust to a future input swap).
    // Otherwise (paste onto the card) route the text into the textarea.
    const text = e.clipboardData?.getData("text/plain");
    if (text && e.target !== textareaRef.current) {
      e.preventDefault();
      setPasteText((prev) => (prev ? `${prev}\n${text}` : text));
    }
  };

  // Guarded close: if the review form has unsaved edits, confirm before
  // discarding. ALL close gestures (Escape, backdrop click, the ✕ button) route
  // through Sheet's onOpenChange, so intercepting there covers every path with one
  // check. A pristine form (or the capture surface, which reports isFormDirty=false)
  // closes immediately — the prompt only fires on real unsaved work.
  //
  // RE-ENTRANCY GUARD (owner bug 2026-07-19, e2e load-sidebar-discard.spec.ts):
  // the confirm dialog portals OUTSIDE the Sheet's content, so clicking its
  // Cancel/Discard buttons is a pointer-down-outside for the Sheet's dismiss
  // layer → Radix fires onOpenChange(false) AGAIN mid-confirm → without this
  // guard requestClose re-enters, confirm() resolves the pending promise false
  // and RE-OPENS the dialog — Cancel looked completely dead (the dialog closed
  // and instantly reopened). While one confirm is in flight, further close
  // requests are the same question already on screen: swallow them.
  const closeConfirmPending = useRef(false);
  const requestClose = async () => {
    if (isSaving) {
      toast.info("The load is saving. Wait for the result before closing.");
      return;
    }
    if (isFormDirty) {
      if (closeConfirmPending.current) return;
      closeConfirmPending.current = true;
      let discard: boolean;
      try {
        discard = await confirm({
          title: "Discard this load?",
          body: "You have unsaved changes. Close without adding the load?",
          confirmLabel: "Discard",
          destructive: true,
        });
      } finally {
        closeConfirmPending.current = false;
      }
      if (!discard) return;
    }
    onClose();
  };

  const requestStartOver = async () => {
    if (isSaving || closeConfirmPending.current) return;
    if (isFormDirty) {
      closeConfirmPending.current = true;
      let discard: boolean;
      try {
        discard = await confirm({
          title: "Start over?",
          body: "Discard the changes to this load and return to import or manual entry?",
          confirmLabel: "Start over",
          destructive: true,
        });
      } finally {
        closeConfirmPending.current = false;
      }
      if (!discard) return;
    }
    parseToken.current++;
    setIsLoading(false);
    setAiData(null);
    setSourceDocumentKey(null);
    setLocalSource(null);
    setContentHash(null);
    setPasteText("");
    setManualMode(false);
    setIsFormDirty(false);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  // Sheet (radix Dialog) owns the shell: it portals to document.body — the
  // load-bearing fix for AppShell's backdrop-blur header, which would otherwise
  // become the containing block for a `position:fixed` child and collapse the
  // panel to header height. Radix also gives us Escape, backdrop-click,
  // focus-trap and focus-return (the old hand-rolled shell had none of those,
  // only backdrop-close). z is raised to the old z-[100]/z-[101] so the panel
  // still covers page chrome above z-50 (default Sheet z-50 would sit under it).
  return (
    <Sheet open={isOpen} onOpenChange={(o) => { if (!o) void requestClose(); }}>
      <SheetContent
        side="right"
        showCloseButton={false}
        overlayClassName="z-[100] backdrop-blur-[2px]"
        className={`w-screen max-w-none sm:max-w-[calc(100vw-32px)] z-[101] p-0 ${localSource ? "sm:w-[1200px]" : "sm:w-[900px]"}`}
        // Drop anywhere INSIDE the sidebar (not just the card) parses — a file
        // released over the header/textarea/margins shouldn't be silently
        // swallowed. Only while the capture surface is up (no drop-onto-form).
        onDrop={!aiData && !manualMode ? handleDrop : undefined}
        onDragOver={!aiData && !manualMode ? (e) => { e.preventDefault(); if (!isDragging) setIsDragging(true); } : undefined}
        onDragLeave={!aiData && !manualMode ? (e) => { e.preventDefault(); if (e.currentTarget === e.target) setIsDragging(false); } : undefined}
      >
        <SheetHeader className="flex-row items-center justify-between gap-4 px-6 py-4">
          <div>
            <SheetTitle className="text-xl">New load</SheetTitle>
            <SheetDescription className="mt-1.5 text-xs flex items-center gap-2">
              {aiData ? "Review imported rate confirmation" : manualMode ? "Enter load details manually" : "Import a rate confirmation or enter the load manually"}
            </SheetDescription>
            {/* Week-Board quick-add: name the driver/day this load is pre-scoped to. */}
            {activePrefill?.pickupDate && (
              <p className="mt-1 text-xs text-muted-foreground">
                Scheduling: {drivers.find((d) => d.id === activePrefill.driverId)?.name ?? "driver"} · {formatDateUTC(activePrefill.pickupDate)}
              </p>
            )}
          </div>
          <SheetClose asChild>
            <Button
              aria-label="Close panel"
              disabled={isSaving}
              variant="outline"
              size="icon"
              className="size-9 rounded-md text-muted-foreground"
            >
              <Plus className="w-5 h-5 rotate-45" weight="light" />
            </Button>
          </SheetClose>
        </SheetHeader>

        <div className="flex-1 min-h-0 overflow-y-auto px-6 py-4 space-y-5">
              {/* ── ONE capture surface (no mode tabs). Drop a file, paste (⌘V),
                  Browse, or type below — routed by gesture, never a mode pick.
                  Shown until a parse fills the form OR the user picks manual entry. */}
              {!aiData && !manualMode && (
                <CapturePanel
                  isLoading={isLoading}
                  isDragging={isDragging}
                  fileInputRef={fileInputRef}
                  textareaRef={textareaRef}
                  pasteText={pasteText}
                  setPasteText={setPasteText}
                  handleFileUpload={handleFileUpload}
                  handlePaste={handlePaste}
                  handleTextParse={handleTextParse}
                  setManualMode={setManualMode}
                />
              )}

              {(aiData || manualMode) && (
                <div className={localSource ? "grid min-w-0 gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(300px,0.7fr)]" : "min-w-0"}>
                <LoadReviewForm
                  aiData={aiData}
                  drivers={drivers}
                  customers={customers}
                  // Back to the capture surface. The form owns its own field state
                  // (torn down when it unmounts on the aiData→null flip), so this
                  // only clears the sidebar-owned parse state; setIsFormDirty(false)
                  // re-arms the dirty guard since no form is mounted to report clean.
                  onStartOver={() => void requestStartOver()}
                  // Week-Board prefill: driver + pickup day. The form seeds its own
                  // (user-editable) fields off this; a parsed rate-con's own values
                  // still win, so a silent overwrite can't discard a correction.
                  prefill={activePrefill ?? undefined}
                  tripLocationReceipts={tripLocationReceipts}
                  onSave={onSave}
                  sourceDocumentKey={sourceDocumentKey}
                  contentHash={contentHash}
                  isSaving={isSaving}
                  // Mirror RHF's dirty flag up so a close (Esc / backdrop / ✕)
                  // mid-edit confirms before discarding unsaved work.
                  onDirtyChange={setIsFormDirty}
                />
                {localSource && <SourcePreview source={localSource} />}
                </div>
              )}
        </div>
      </SheetContent>
    </Sheet>
  );
};
