import { Readable } from "node:stream";
import { NextRequest, NextResponse } from "next/server";
import { logAction } from "@/lib/audit";
import { clientIp } from "@/lib/client-ip";
import {
  createDotPackage,
  dotPackageDownloadName,
  type DotPackageDocument,
  type DotPackageDriver,
} from "@/lib/compliance-export";
import { complianceExportQuerySchema, parseOr400 } from "@/lib/validation";
import { captureError } from "@/lib/observe";
import { requireRole } from "@/lib/require-role";
import { getDocumentStream, isOrgNamespacedKey } from "@/lib/storage";
import { withOrg } from "@/lib/with-org";
import { listSlotsWithCurrentVersion } from "@/lib/compliance/doc-current";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type ExportLookup =
  | { status: "not_found" }
  | { status: "bad_pointer"; driver: DotPackageDriver; documentId: string }
  | { status: "ok"; driver: DotPackageDriver };

export async function GET(request: NextRequest) {
  const org = await requireRole(["admin", "accountant"]);
  if (org instanceof NextResponse) return org;

  const parsed = parseOr400(complianceExportQuerySchema, {
    driverId: request.nextUrl.searchParams.get("driverId") ?? undefined,
  });
  if (parsed instanceof NextResponse) return parsed;

  const { driverId } = parsed;
  const openedStreams: Readable[] = [];
  try {
    // Metadata lookup, pointer validation, and awaited audit all share the RLS
    // transaction. Storage I/O begins only after the transaction has closed.
    const lookup = await withOrg<ExportLookup>(org.orgId, async (tx) => {
      const driverRow = await tx.driver.findFirst({
        where: { id: driverId, orgId: org.orgId },
        select: { id: true, name: true },
      });
      if (!driverRow) return { status: "not_found" };

      // The spine, not the DriverDocument relation (F-2, §0.1) — the client
      // stopped selecting that table in release 1 (PR #435); it was dropped in
      // release 2, migration 20260829160000. This route was grep-invisible to the
      // retirement surface because it reached the legacy table through the
      // Prisma *relation* name, not the model name. Only ACTIVE slots'
      // CURRENT versions ship in the audit package — an archived slot or a
      // superseded version is retention, not the file
      // an auditor asks for today.
      const slots = await listSlotsWithCurrentVersion(tx, org.orgId, {
        type: "Driver",
        id: driverRow.id,
      });
      const documents: DotPackageDocument[] = slots
        .filter((slot) => slot.currentVersion !== null)
        .map((slot) => ({
          id: slot.currentVersion!.id,
          category: slot.category,
          docClass: slot.docClass,
          filename: slot.currentVersion!.filename,
          fileKey: slot.currentVersion!.fileKey,
          expiresOn: slot.currentVersion!.expiresOn,
          issuedOn: slot.currentVersion!.issuedOn,
          notes: slot.currentVersion!.notes,
          createdAt: slot.currentVersion!.createdAt,
        }));
      const driver: DotPackageDriver = { id: driverRow.id, name: driverRow.name, documents };

      const badPointer = documents.find(
        (document) =>
          document.fileKey &&
          !isOrgNamespacedKey(document.fileKey, org.orgId, "compliance-docs")
      );
      if (badPointer) {
        return { status: "bad_pointer", driver, documentId: badPointer.id };
      }

      await logAction(
        org,
        {
          action: "compliance.dotPackage.request",
          entityType: "Driver",
          entityId: driver.id,
          changes: { documentCount: documents.length },
          route: "GET /api/compliance/export",
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      );
      return { status: "ok", driver };
    });

    if (lookup.status === "not_found") {
      return NextResponse.json({ error: "Driver not found" }, { status: 404 });
    }
    if (lookup.status === "bad_pointer") {
      captureError(new Error("driver-document fileKey outside org namespace"), {
        scope: "api.compliance.export.namespace",
        extra: { orgId: org.orgId, driverId, documentId: lookup.documentId },
      });
      return NextResponse.json({ error: "DOT package unavailable" }, { status: 404 });
    }

    const streams = new Map<string, Readable>();
    for (const document of lookup.driver.documents) {
      if (!document.fileKey) continue;
      const stream = await getDocumentStream(document.fileKey);
      stream.once("error", (error) => {
        captureError(error, {
          scope: "api.compliance.export.sourceStream",
          extra: { orgId: org.orgId, driverId, documentId: document.id },
        });
      });
      openedStreams.push(stream);
      streams.set(document.id, stream);
    }

    const archive = createDotPackage(lookup.driver, streams);
    archive.once("error", (error) => {
      captureError(error, {
        scope: "api.compliance.export.archiveStream",
        extra: { orgId: org.orgId, driverId },
      });
    });
    return new Response(Readable.toWeb(archive) as ReadableStream<Uint8Array>, {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${dotPackageDownloadName(lookup.driver)}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    for (const stream of openedStreams) stream.destroy();
    captureError(error, {
      scope: "api.compliance.export.GET",
      extra: { orgId: org.orgId, driverId },
    });
    return NextResponse.json({ error: "Failed to build DOT package" }, { status: 500 });
  }
}
