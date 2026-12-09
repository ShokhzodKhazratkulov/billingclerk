"use client";

/**
 * The capture surface of IngestionSidebar: drop a file / paste (⌘V) / browse, or
 * type raw dispatch text and hit Parse. Extracted verbatim from ingestion-sidebar.tsx
 * — see that file for the state/effects that own aiData, isLoading, etc. This
 * component is purely presentational + wires the passed-in handlers; it owns no
 * state of its own.
 */
import React from "react";
import {
  DownloadSimple as Download,
  Lightning as Zap,
} from "@/components/kit/icons";
import { cn } from "@/lib/utils";
import { KitButton } from "@/components/kit/button";
import { Textarea } from "@/components/kit/textarea";

export function CapturePanel({
  isLoading,
  isDragging,
  fileInputRef,
  textareaRef,
  pasteText,
  setPasteText,
  handleFileUpload,
  handlePaste,
  handleTextParse,
  setManualMode,
}: {
  isLoading: boolean;
  isDragging: boolean;
  fileInputRef: React.RefObject<HTMLInputElement | null>;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  pasteText: string;
  setPasteText: React.Dispatch<React.SetStateAction<string>>;
  handleFileUpload: (e: React.ChangeEvent<HTMLInputElement>) => void;
  handlePaste: (e: React.ClipboardEvent) => void;
  handleTextParse: () => void;
  setManualMode: (v: boolean) => void;
}) {
  return (
    <div className="space-y-4">
      <div
        onClick={() => !isLoading && fileInputRef.current?.click()}
        onPaste={handlePaste}
        tabIndex={0}
        role="button"
        aria-label="Import rate confirmation: drop a file, paste, or browse"
        onKeyDown={(e) => { if ((e.key === "Enter" || e.key === " ") && !isLoading) { e.preventDefault(); fileInputRef.current?.click(); } }}
        className={cn(
          "group relative h-44 border-2 border-dashed rounded-lg flex flex-col items-center justify-center text-center px-6 transition-all cursor-pointer outline-none focus-visible:ring-ring focus-visible:ring-[3px]",
          isDragging ? "border-primary bg-primary/5" : "bg-muted/40 hover:bg-muted hover:border-primary"
        )}
      >
        <input type="file" ref={fileInputRef} onChange={handleFileUpload} className="hidden" accept=".pdf,image/*" />
        {isLoading ? (
          <div className="text-center">
            <div className="size-12 border-4 border-muted border-t-primary rounded-full animate-spin mx-auto mb-4" />
            <p className="text-sm font-medium text-foreground">Reading rate confirmation…</p>
          </div>
        ) : isDragging ? (
          <>
            <div className="size-12 bg-primary/10 rounded-lg flex items-center justify-center mb-3 border border-primary/30">
              <Download className="w-6 h-6 text-primary" weight="light" />
            </div>
            <p className="text-sm font-semibold text-primary">Drop to attach</p>
          </>
        ) : (
          <>
            <div className="size-12 bg-background rounded-lg flex items-center justify-center mb-3 shadow-sm border group-hover:bg-muted transition-all">
              <Download className="w-6 h-6 text-muted-foreground group-hover:text-primary" weight="light" />
            </div>
            <p className="text-sm font-semibold text-foreground">Import rate confirmation</p>
            <p className="text-xs text-muted-foreground mt-2">
              or paste it (⌘V) · or <span className="text-primary font-medium">browse</span>
            </p>
            <p className="mt-3 text-2xs text-muted-foreground">PDF · JPEG · PNG</p>
          </>
        )}
      </div>

      {/* Text path, folded into the SAME surface (not a tab). Type/paste
          raw dispatch text, then Parse. */}
      <div className="space-y-3">
        <p className="text-xs font-medium text-muted-foreground">Just have the text? Paste it here</p>
        <Textarea
          ref={textareaRef}
          value={pasteText}
          onChange={(e) => setPasteText(e.target.value)}
          rows={4}
          disabled={isLoading}
          placeholder={"e.g. Pickup Dallas TX, deliver Phoenix AZ · 2 cars · $1,200 gross · Net 30 · Broker Acme · load #88213"}
          className="w-full px-4 py-3 bg-transparent border border-input rounded-md text-sm shadow-xs focus-visible:ring-ring focus-visible:ring-[3px] outline-none transition-all resize-y font-mono disabled:bg-surface-sunken disabled:text-muted-foreground"
        />
        {pasteText.trim().length >= 10 && (
          <KitButton
            type="button"
            onClick={handleTextParse}
            isLoading={isLoading}
            className="w-full h-11 gap-2 rounded-md active:scale-[0.99]"
          >
            <Zap className="w-4 h-4 fill-current" /> Extract load details
          </KitButton>
        )}
      </div>

      {/* The only explicit alternate path: enter fields by hand. */}
      <KitButton
        type="button"
        onClick={() => setManualMode(true)}
        disabled={isLoading}
        variant="outline"
        className="w-full h-10 font-medium"
      >
        Enter manually
      </KitButton>
    </div>
  );
}
