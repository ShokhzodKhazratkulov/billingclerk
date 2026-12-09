"use client";

/**
 * Load drawer — "Documents" section (D2, own file: the drawer is near its LOC
 * budget — same split precedent as load-inspections.tsx). Lists the load's
 * attached Document rows (filename, source badge, date, download) and an attach
 * button. Lazy like HistorySection: collapsed by default, the GET fires only
 * once expanded.
 *
 * C-8: a "use client" module — talks ONLY to the use-loads.ts hooks over fetch,
 * no server imports. C-4: the upload mutation invalidates this load's docs key so
 * the list refreshes without a manual refetch or useState(serverList).
 *
 * This is an ops surface (attach a rate-con / POD to a load, download it later),
 * NOT a gallery — kept lean: a row list + one attach button, no previews.
 */
import * as React from "react";
import { CaretDown, Paperclip, DownloadSimple, Plus } from "@/components/kit/icons";
import { toast } from "@/components/kit/toast";
import { cn } from "@/lib/utils";
import {
  useLoadDocuments,
  useUploadLoadDocument,
  loadDocumentDownloadHref,
} from "@/lib/hooks/use-loads";
import { Badge } from "@/components/kit/badge";
import { Button } from "@/components/kit/button";
import {
  RadioGroup,
  RadioGroupItem,
} from "@/components/kit/radio-group";

/** Document.source → a short human badge label + tone. Mirrors the source union
 *  (telegram | web-upload | email | manual-attach); an unknown value degrades to
 *  the raw string (neutral). */
const SOURCE_META: Record<string, { label: string; variant: "neutral" | "info" | "success" }> = {
  "manual-attach": { label: "Attached", variant: "info" },
  "web-upload": { label: "Upload", variant: "neutral" },
  telegram: { label: "Telegram", variant: "neutral" },
  email: { label: "Email", variant: "success" },
};

/** The client-side mirror of the POST route's whitelist — used only for the file
 *  input's `accept` hint + a friendly pre-flight reject (the server re-validates;
 *  this is UX, not the security gate — C-2 lives server-side). */
const ACCEPT = "application/pdf,image/png,image/jpeg,image/webp";
const MAX_BYTES = 10 * 1024 * 1024;

function fileSize(bytes: number | null): string {
  if (bytes == null || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** The two document types a user declares at attach. DEFAULT "evidence" (fail-safe —
 *  only an explicit "ratecon" drives verification, server-enforced via checks.ts). */
type AttachKind = "ratecon" | "evidence";
const KIND_CHOICES: readonly { value: AttachKind; label: string }[] = [
  { value: "evidence", label: "Other evidence" },
  { value: "ratecon", label: "Ratecon" },
];

export function LoadDocumentsSection({ loadId, canAttach }: { loadId: string; canAttach: boolean }) {
  const [open, setOpen] = React.useState(false);
  // The declared type for the NEXT attach. Default "evidence" (the safe non-comparand
  // — a POD/BOL attached without a thought never falsely money/VIN/route-verifies).
  const [kind, setKind] = React.useState<AttachKind>("evidence");
  const { data: docs = [], isLoading, isError, refetch } = useLoadDocuments(loadId, { enabled: open });
  const upload = useUploadLoadDocument();
  const inputRef = React.useRef<HTMLInputElement>(null);

  const onPick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    // Reset the input so re-picking the SAME file still fires onChange.
    e.target.value = "";
    if (!file || !canAttach) return;
    // Friendly pre-flight (the server is the real gate). Keep messages actionable.
    if (!ACCEPT.split(",").includes(file.type)) {
      toast.error("Unsupported file type. Attach a PDF or image (PNG/JPEG/WebP).");
      return;
    }
    if (file.size > MAX_BYTES) {
      toast.error("File too large (max 10MB).");
      return;
    }
    upload.mutate(
      // The declared TYPE rides along (never a pointer). Server fail-safes an absent/
      // unknown kind to "evidence"; only "ratecon" makes the doc a verify comparand.
      { loadId, file, kind },
      {
        onSuccess: (result) => {
          if (result.needsReview) {
            toast.warning("Document attached, but the ratecon could not be verified. Review this load.");
          } else {
            toast.success("Document attached.");
          }
        },
        onError: (err) => toast.error(err.message),
      }
    );
  };

  return (
    <div className="space-y-3">
      <Button
        onClick={() => setOpen((o) => !o)}
        variant="ghost"
        className="w-full h-auto justify-between px-0 text-xs font-semibold text-foreground uppercase tracking-wide hover:bg-transparent"
      >
        Documents
        <CaretDown className={cn("w-3.5 h-3.5 text-muted-foreground transition-transform", open && "rotate-180")} weight="bold" />
      </Button>

      {open && (
        <div className="space-y-3">
          {/* Hidden file input driven by the attach button. */}
          {canAttach && (
            <input
              ref={inputRef}
              type="file"
              accept={ACCEPT}
              className="sr-only"
              onChange={onPick}
              aria-hidden="true"
              tabIndex={-1}
            />
          )}

          {isLoading ? (
            <div className="space-y-2">
              {[0, 1].map((i) => <div key={i} className="h-11 rounded-md bg-muted/60 animate-pulse" />)}
            </div>
          ) : isError ? (
            <div className="flex items-center justify-between gap-3 rounded-md border border-danger/30 bg-danger-bg px-3 py-2.5">
              <span className="text-sm text-danger">Couldn&apos;t load documents.</span>
              <Button
                onClick={() => void refetch()}
                variant="ghost"
                className="h-auto shrink-0 px-0 text-xs font-medium text-danger hover:bg-transparent hover:underline"
              >
                Retry
              </Button>
            </div>
          ) : docs.length === 0 ? (
            <p className="text-sm text-muted-foreground">No documents attached yet.</p>
          ) : (
            <div className="divide-y border rounded-md">
              {docs.map((doc) => {
                const meta = SOURCE_META[doc.source] ?? { label: doc.source, variant: "neutral" as const };
                const size = fileSize(doc.sizeBytes);
                return (
                  <div key={doc.id} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-2 min-w-0">
                        <Paperclip className="size-3.5 shrink-0 text-muted-foreground" weight="bold" />
                        <span className="font-medium text-foreground truncate">{doc.filename || "document"}</span>
                        {/* A "Ratecon" badge marks the docs that DRIVE verification
                            (kind==="ratecon"); evidence rows show only the source badge. */}
                        {doc.kind === "ratecon" && <Badge variant="success">Ratecon</Badge>}
                        <Badge variant={meta.variant}>{meta.label}</Badge>
                      </div>
                      <div className="text-xs text-muted-foreground pl-6">
                        {new Date(doc.createdAt).toLocaleDateString()}
                        {size ? ` · ${size}` : ""}
                      </div>
                    </div>
                    <a
                      href={loadDocumentDownloadHref(loadId, doc.id)}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={`Download ${doc.filename || "document"}`}
                      className="flex size-9 shrink-0 items-center justify-center rounded-md text-primary hover:bg-muted"
                    >
                      <DownloadSimple className="w-4 h-4" weight="bold" />
                    </a>
                  </div>
                );
              })}
            </div>
          )}

          {/* Declare the document TYPE for the next attach — a segmented control
              (radiogroup semantics), DEFAULT "Other evidence" (fail-safe). Only a
              "Ratecon" attach makes the doc drive money/VIN/route verification. */}
          {canAttach && (
            <div className="flex flex-wrap items-center gap-2">
              <RadioGroup
                value={kind}
                onValueChange={(value) => setKind(value as AttachKind)}
                disabled={upload.isPending}
                orientation="horizontal"
                aria-label="Document type"
                className="inline-flex grid-cols-2 gap-0.5 rounded-md border bg-muted/40 p-0.5"
              >
                {KIND_CHOICES.map((c) => (
                  <RadioGroupItem
                    key={c.value}
                    value={c.value}
                    className={cn(
                      "h-8 rounded px-3 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:bg-muted disabled:text-muted-foreground",
                      kind === c.value
                        ? "bg-background text-foreground shadow-xs"
                        : "text-muted-foreground hover:text-foreground"
                    )}
                  >
                    {c.label}
                  </RadioGroupItem>
                ))}
              </RadioGroup>
              <Button
                variant="outline"
                size="sm"
                className="gap-1.5"
                onClick={() => inputRef.current?.click()}
                isLoading={upload.isPending}
                disabled={upload.isPending}
              >
                <Plus className="size-3.5" weight="bold" />
                Attach document
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
