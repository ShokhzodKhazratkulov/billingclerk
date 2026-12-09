"use client";

/**
 * Phase S stage 3 — the statement route. Fetches the assembled StatementVM for
 * one settlement (GET /api/settlements/statement?id=<param>, served by
 * src/lib/statement.ts) and renders the printable StatementDocument.
 *
 * Chrome (the toolbar) is screen-only via .print-hide; the document itself
 * carries .print-document (see globals.css @media print). Browser
 * print-to-PDF over this page IS the v1 PDF export — what you see is what
 * prints, minus the toolbar.
 *
 * Data layer follows the repo pattern: requestJson (401 → login redirect built
 * in) inside TanStack useQuery; Skeleton while loading; QueryError + retry on
 * failure. No money math or date formatting here — the VM arrives fully
 * formatted-ready (cents + date strings) and StatementDocument renders it.
 */
import * as React from "react";
import { useParams } from "next/navigation";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ArrowLeft, CaretDown, CopySimple, DownloadSimple, EnvelopeSimple, Printer, ShareNetwork } from "@/components/kit/icons";
import { toast } from "@/components/kit/toast";

import { AppShell } from "@/components/kit/app-shell";
import { StatementDocument } from "@/components/statement-document";
import { Button } from "@/components/kit/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/kit/dropdown-menu";
import { BlockSkeleton, QueryError } from "@/components/kit/query-state";
import { requestJson } from "@/lib/hooks/request-json";
import { useMe } from "@/lib/hooks/use-me";
import { shareStatement, type ShareResult } from "@/lib/share";
import type { StatementVM } from "@/lib/statement";

export default function StatementPage() {
  const params = useParams<{ id: string }>();
  const id = params?.id;
  const { data: me } = useMe();
  const canDeliver = ["owner", "admin", "accountant"].includes(me?.role ?? "");

  const query = useQuery<StatementVM>({
    queryKey: ["settlement-statement", id ?? null],
    queryFn: () =>
      requestJson<StatementVM>(
        `/api/settlements/statement?id=${encodeURIComponent(id ?? "")}`
      ),
    enabled: !!id,
  });

  const resend = useMutation<{ sent: boolean; duplicate?: boolean }, Error>({
    mutationFn: () =>
      requestJson<{ sent: boolean; duplicate?: boolean }>("/api/settlements/statement", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, requestId: crypto.randomUUID() }),
      }),
    onSuccess: (result) => {
      if (result.duplicate) toast.info("This statement resend was already processed.");
      else toast.success("Statement email sent.");
    },
    onError: (error) => toast.error(error.message),
  });

  const [sharing, setSharing] = React.useState(false);

  // Feature-detect at CLICK time (not render): navigator.share exists on
  // Windows Chrome/Edge + macOS Safari + all mobile, but Firefox/older
  // desktops lack it entirely — a render-time check would either flash a dead
  // button or hide a live one behind SSR's lack of `navigator`.
  const handleShare = React.useCallback(async () => {
    if (!id || !query.data) return;
    const nav = typeof navigator === "undefined" ? undefined : navigator;
    if (typeof nav?.share !== "function" && typeof nav?.canShare !== "function") {
      // No Web Share support at all — this branch shouldn't normally be
      // reachable (the button renders a fallback menu instead in that case),
      // but stay defensive rather than call into a missing API.
      return;
    }
    setSharing(true);
    try {
      const result: ShareResult = await shareStatement({
        fetchUrl: `/api/settlements/statement?id=${encodeURIComponent(id)}&download=1`,
        pageUrl: window.location.href,
        meta: {
          driverName: query.data.header.driver.name,
          periodLabel: query.data.meta.workPeriodLabel,
          statementNumber: query.data.meta.statementNumber,
        },
      });
      if (result.outcome === "error") toast.error(result.message);
      // "cancelled" (user closed the share sheet) and "shared" both stay
      // silent — a share sheet closing isn't a failure worth a toast.
    } finally {
      setSharing(false);
    }
  }, [id, query.data]);

  const handleCopyLink = React.useCallback(async () => {
    try {
      if (!navigator.clipboard) throw new Error("Clipboard API unavailable");
      await navigator.clipboard.writeText(window.location.href);
      toast.success("Link copied");
    } catch {
      toast.error("Couldn't copy the link");
    }
  }, []);

  // navigator.share is undefined during SSR and on unsupported browsers
  // (Firefox, older desktop Chrome/Edge). Read it lazily on the client via
  // state so the button never flashes a dead affordance during hydration.
  const [shareSupported, setShareSupported] = React.useState(false);
  React.useEffect(() => {
    setShareSupported(typeof navigator !== "undefined" && (typeof navigator.share === "function" || typeof navigator.canShare === "function"));
  }, []);

  return (
    <AppShell>
      <div className="mx-auto max-w-3xl px-8 py-6">
        {/* Screen-only toolbar — hidden in print. */}
        <div className="print-hide mb-6 flex items-center justify-between">
          <Button href="/settlements" variant="ghost" size="sm">
            <ArrowLeft />
            Back to settlements
          </Button>
          <div className="flex flex-wrap items-center justify-end gap-2">
            {canDeliver && (
              <>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => resend.mutate()}
                  disabled={!query.data || resend.isPending}
                >
                  <EnvelopeSimple />
                  {resend.isPending ? "Sending…" : "Resend statement email"}
                </Button>
                <Button
                  href={`/api/settlements/statement?id=${encodeURIComponent(id ?? "")}&download=1`}
                  variant="outline"
                  size="sm"
                >
                  <DownloadSimple />
                  Download PDF
                </Button>
                {/* Always a menu, on every platform. When native Web Share is
                    supported the first item fires the OS share sheet; Copy link
                    + Download sit under it as a guaranteed escape. This matters
                    most on WINDOWS Chromium: the system share sheet opens but
                    usually has NO Telegram target, and a native file-share that
                    "succeeds" (sheet opened, then cancelled) never surfaces a
                    fallback on its own — so a Windows user who finds no Telegram
                    would otherwise be stuck. Now they reopen Share▾ → Download →
                    drag the PDF into Telegram Desktop. iOS/Android/macOS keep
                    Telegram in their native sheet, so their first item is all
                    they need. Unsupported desktops (Firefox) simply omit the
                    native item and show Copy link / Download only. */}
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="outline" size="sm" aria-label="Share statement" disabled={!query.data || sharing}>
                      <ShareNetwork />
                      {sharing ? "Sharing…" : "Share"}
                      <CaretDown />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    {shareSupported && (
                      <DropdownMenuItem onSelect={() => void handleShare()}>
                        <ShareNetwork />
                        Share to app…
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuItem onSelect={() => void handleCopyLink()}>
                      <CopySimple />
                      Copy link
                    </DropdownMenuItem>
                    <DropdownMenuItem asChild>
                      <a href={`/api/settlements/statement?id=${encodeURIComponent(id ?? "")}&download=1`}>
                        <DownloadSimple />
                        Download
                      </a>
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </>
            )}
            <Button
              variant="outline"
              size="sm"
              onClick={() => window.print()}
              disabled={!query.data}
            >
              <Printer />
              Print
            </Button>
          </div>
        </div>

        {query.isPending ? (
          <div className="space-y-4" aria-label="Loading statement">
            <BlockSkeleton className="h-32 w-full" />
            <BlockSkeleton className="h-20 w-full" />
            <BlockSkeleton className="h-40 w-full" />
            <BlockSkeleton className="h-24 w-full" />
          </div>
        ) : query.isError ? (
          <QueryError
            message={query.error instanceof Error ? query.error.message : undefined}
            onRetry={() => query.refetch()}
          />
        ) : query.data ? (
          <StatementDocument vm={query.data} />
        ) : null}
      </div>
    </AppShell>
  );
}
