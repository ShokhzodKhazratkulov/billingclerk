"use client";

/**
 * BOL document route (eBOL v1) — org-side print page. Fetches the assembled
 * InspectionVM (GET /api/inspections/document?inspectionId=<param>) and
 * renders the printable InspectionDocument. Mirrors the invoice print page,
 * with one addition: the Print button is ALSO gated on every <img> (photos +
 * signatures) having loaded — photos ARE content on a condition report, so
 * printing before they land would ship a BOL with blank evidence frames.
 *
 * The API 404s for Draft inspections (C-2 guessable-URL guard) — that renders
 * as the clean "hasn't been signed" message, not an error wall.
 */
import * as React from "react";
import { useParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Printer } from "@phosphor-icons/react";

import { AppShell } from "@/components/kit/app-shell";
import { InspectionDocument } from "@/components/inspection-document";
import { Button } from "@/components/kit/button";
import { BlockSkeleton, QueryError } from "@/components/kit/query-state";
import { requestJson } from "@/lib/hooks/request-json";
import type { InspectionVM } from "@/lib/inspection-shared";

export default function InspectionBolPage() {
  const params = useParams<{ inspectionId: string }>();
  const inspectionId = params?.inspectionId;

  const query = useQuery<InspectionVM>({
    queryKey: ["inspection-document", inspectionId ?? null],
    queryFn: () =>
      requestJson<InspectionVM>(
        `/api/inspections/document?inspectionId=${encodeURIComponent(inspectionId ?? "")}`
      ),
    enabled: !!inspectionId,
  });

  const vm = query.data;
  // Image gate: photos + one image per present signature. Settled = loaded OR
  // errored (an error must not wedge the button forever). Counter resets when
  // a different document renders (keyed effect below + key on the component).
  const totalImages = vm
    ? vm.photos.length +
      (vm.signatures.consignor ? 1 : 0) +
      (vm.signatures.pickupDriver ? 1 : 0) +
      (vm.signatures.consignee ? 1 : 0)
    : 0;
  const [settled, setSettled] = React.useState(0);
  const vmId = vm?.id;
  React.useEffect(() => {
    setSettled(0);
  }, [vmId]);
  const onImageSettled = React.useCallback(() => setSettled((s) => s + 1), []);
  const imagesReady = settled >= totalImages;

  const notSigned =
    query.isError &&
    query.error instanceof Error &&
    query.error.message.includes("hasn't been signed");

  return (
    <AppShell>
      <div className="mx-auto max-w-3xl px-4 sm:px-6 lg:px-8 py-6">
        {/* Screen-only toolbar — hidden in print. */}
        <div className="print-hide mb-6 flex items-center justify-between">
          <Button href="/dispatch" variant="ghost" size="sm">
            <ArrowLeft />
            Back to dispatch
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => window.print()}
            disabled={!vm || !imagesReady}
          >
            <Printer />
            {vm && !imagesReady
              ? `Preparing photos ${Math.min(settled, totalImages)}/${totalImages}…`
              : "Print"}
          </Button>
        </div>

        {query.isPending ? (
          <div className="space-y-4" aria-label="Loading bill of lading">
            <BlockSkeleton className="h-32 w-full" />
            <BlockSkeleton className="h-20 w-full" />
            <BlockSkeleton className="h-40 w-full" />
          </div>
        ) : notSigned ? (
          <div className="rounded-lg border border-border bg-muted/30 p-8 text-center">
            <h1 className="text-base font-semibold text-foreground">
              This inspection hasn&apos;t been signed yet
            </h1>
            <p className="mt-2 text-sm text-muted-foreground">
              The BOL becomes available once the pickup or delivery phase is signed on the
              driver&apos;s capture link.
            </p>
          </div>
        ) : query.isError ? (
          <QueryError
            message={query.error instanceof Error ? query.error.message : undefined}
            onRetry={() => query.refetch()}
          />
        ) : vm ? (
          <InspectionDocument key={vm.id} vm={vm} onImageSettled={onImageSettled} />
        ) : null}
      </div>
    </AppShell>
  );
}
