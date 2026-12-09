"use client";

/**
 * Invoice document route (Phase 7 #5). Fetches the assembled InvoiceVM for one
 * load's invoice (GET /api/invoices/document?loadId=<param>) and renders the
 * printable InvoiceDocument.
 *
 * Chrome (the toolbar) is screen-only via .print-hide; the document carries
 * .print-document (globals.css @media print, shared with the statement).
 * Browser print-to-PDF over this page IS the v1 PDF export — what you see is
 * what prints, minus the toolbar. Mirrors the settlement statement page.
 */
import * as React from "react";
import { useParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Printer } from "@/components/kit/icons";

import { AppShell } from "@/components/kit/app-shell";
import { InvoiceDocument } from "@/components/invoice-document";
import { Button } from "@/components/kit/button";
import { BlockSkeleton, QueryError } from "@/components/kit/query-state";
import { requestJson } from "@/lib/hooks/request-json";
import type { InvoiceVM } from "@/lib/invoice-document";
import { invoiceDocumentKey } from "@/lib/hooks/invoice-document-keys";

export default function InvoicePage() {
  const params = useParams<{ loadId: string }>();
  const loadId = params?.loadId;

  const query = useQuery<InvoiceVM>({
    queryKey: invoiceDocumentKey(loadId ?? null),
    queryFn: () =>
      requestJson<InvoiceVM>(
        `/api/invoices/document?loadId=${encodeURIComponent(loadId ?? "")}`
      ),
    enabled: !!loadId,
  });

  return (
    <AppShell>
      <div className="mx-auto max-w-3xl px-4 sm:px-6 lg:px-8 py-6">
        {/* Screen-only toolbar — hidden in print. */}
        <div className="print-hide mb-6 flex items-center justify-between">
          <Button href="/billing" variant="ghost" size="sm">
            <ArrowLeft />
            Back to billing
          </Button>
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

        {query.isPending ? (
          <div className="space-y-4" aria-label="Loading invoice">
            <BlockSkeleton className="h-32 w-full" />
            <BlockSkeleton className="h-20 w-full" />
            <BlockSkeleton className="h-40 w-full" />
          </div>
        ) : query.isError ? (
          <QueryError
            message={query.error instanceof Error ? query.error.message : undefined}
            onRetry={() => query.refetch()}
          />
        ) : query.data ? (
          <InvoiceDocument vm={query.data} />
        ) : null}
      </div>
    </AppShell>
  );
}
