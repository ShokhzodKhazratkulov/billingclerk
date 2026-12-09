import "server-only";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { withOrg } from "@/lib/with-org";
import { readInspectionDocument } from "@/lib/inspection-read";
import type { InspectionVM } from "@/lib/inspection-shared";
import { captureError } from "@/lib/observe";
import { getDocumentUrl, isOrgNamespacedKey, isStorageConfigured } from "@/lib/storage";
import { recognizeFrameBodyType, type FrameArtView, type FrameBodyType } from "@/lib/vehicle-frames-paths";
import type { ClaimCostRow, ClaimDetail, ClaimLinkRow } from "./claim-dto";
import { readClaim } from "./claim-read";

/**
 * The chargeback packet's view model (spec §4.1/§0.5/§12.5). SERVER-ONLY.
 *
 *   - Frame art is read from public/frames with `fs` and embedded as data
 *     URIs. A missing/unreadable PNG THROWS → the route answers 500 +
 *     captureError, never a packet with a blank diagram (a 200 that lies).
 *     `next.config.ts` traces public/frames into the function bundle under the
 *     ESCAPED route key (R1-F5); the preview-deployment packet GET is the
 *     BLOCKING gate that proves the bytes travelled.
 *   - Photos and signatures are fetched server-side through getDocumentUrl
 *     exactly like statement-pdf.tsx's logo: sniffed (PNG/JPEG only — react-pdf
 *     renders nothing else), fail-SOFT per image (captured, rendered as a
 *     placeholder caption). A photo outage must not block a packet the way a
 *     missing diagram must. Storage keys never leave this module.
 */
export interface PacketPhoto {
  id: string;
  phase: string;
  angle: string | null;
  caption: string | null;
  damageId: string | null;
  createdAt: string;
  /** null = unavailable (storage off, fetch failed, unsupported format). */
  dataUri: string | null;
}

export interface ClaimPacketVM {
  claim: ClaimDetail;
  links: ClaimLinkRow[];
  costs: ClaimCostRow[];
  netCostCents: number;
  evidence: InspectionVM | null;
  frameArt: {
    bodyType: FrameBodyType;
    recognized: boolean;
    matched: string | null;
    /** data URIs keyed by ART view (right renders the left art mirrored). */
    png: Partial<Record<FrameArtView, string>>;
  } | null;
  photos: PacketPhoto[];
  signatures: { consignor: string | null; pickupDriver: string | null; consignee: string | null };
  generatedAt: string;
}

export type ClaimPacketReadResult =
  | { status: "ok"; vm: ClaimPacketVM }
  | { status: "not_found" }
  | { status: "evidence_not_ready" };

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function sniffMime(bytes: Buffer): "image/png" | "image/jpeg" | null {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(PNG_MAGIC)) return "image/png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  return null;
}

/** HARD-FAIL: the diagram is the packet's evidence; a blank box is worse than a 500. */
export async function readFrameArtDataUri(bodyType: FrameBodyType, view: FrameArtView): Promise<string> {
  const file = path.join(process.cwd(), "public", "frames", `${bodyType}-${view}.png`);
  const bytes = await readFile(file);
  if (sniffMime(bytes) !== "image/png") throw new Error(`frame art is not a PNG: ${file}`);
  return `data:image/png;base64,${bytes.toString("base64")}`;
}

/** FAIL-SOFT per image: null on any failure, captured for observability. */
async function fetchImageDataUri(fileKey: string, orgId: string, scope: string): Promise<string | null> {
  try {
    if (!isOrgNamespacedKey(fileKey, orgId, "inspections")) {
      captureError(new Error("inspection fileKey outside org namespace"), { scope, extra: { orgId } });
      return null;
    }
    const url = await getDocumentUrl(fileKey);
    const response = await fetch(url, { signal: AbortSignal.timeout(5_000) });
    if (!response.ok) throw new Error(`image fetch returned ${response.status}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    const mime = sniffMime(bytes);
    if (!mime) return null;
    return `data:${mime};base64,${bytes.toString("base64")}`;
  } catch (error) {
    captureError(error, { scope, extra: { orgId } });
    return null;
  }
}

export async function readClaimPacket(orgId: string, id: string): Promise<ClaimPacketReadResult> {
  const read = await withOrg(orgId, (tx) => readClaim(tx, orgId, id));
  if (!read) return { status: "not_found" };

  let evidence: InspectionVM | null = null;
  let frameArt: ClaimPacketVM["frameArt"] = null;
  let photos: PacketPhoto[] = [];
  const signatures: ClaimPacketVM["signatures"] = { consignor: null, pickupDriver: null, consignee: null };

  if (read.claim.inspectionId) {
    const doc = await readInspectionDocument(orgId, read.claim.inspectionId);
    // The BOL's own C-2 rule: a Draft/Voided inspection is not evidence yet.
    if (doc.status !== "ok") return { status: "evidence_not_ready" };
    evidence = doc.vm;

    const recognition = recognizeFrameBodyType(evidence.load.vehicleType, evidence.load.vehicleInfo);
    const viewsWithMarks = new Set<FrameArtView>(["left"]);
    for (const d of evidence.damages) {
      if (d.view) viewsWithMarks.add(d.view === "right" ? "left" : d.view);
    }
    const png: Partial<Record<FrameArtView, string>> = {};
    for (const view of viewsWithMarks) png[view] = await readFrameArtDataUri(recognition.bodyType, view);
    frameArt = { bodyType: recognition.bodyType, recognized: recognition.recognized, matched: recognition.matched, png };

    if (isStorageConfigured()) {
      const linkedIds = read.links.map((l) => l.damageId);
      const anchorIds = evidence.damages.filter((d) => linkedIds.includes(d.id) && d.anchorPhotoId).map((d) => d.anchorPhotoId as string);
      const rows = await withOrg(orgId, (tx) =>
        Promise.all([
          tx.inspectionPhoto.findMany({
            where: {
              orgId,
              inspectionId: read.claim.inspectionId!,
              OR: [{ damageId: { in: linkedIds } }, { id: { in: anchorIds } }],
            },
            orderBy: { createdAt: "asc" },
            select: { id: true, phase: true, angle: true, caption: true, damageId: true, createdAt: true, fileKey: true },
          }),
          tx.loadInspection.findFirst({
            where: { id: read.claim.inspectionId!, orgId },
            select: { consignorSignatureKey: true, pickupDriverSignatureKey: true, consigneeSignatureKey: true },
          }),
        ])
      );
      const [photoRows, sigRow] = rows;
      photos = await Promise.all(
        photoRows.map(async (p) => ({
          id: p.id,
          phase: p.phase,
          angle: p.angle,
          caption: p.caption,
          damageId: p.damageId,
          createdAt: p.createdAt.toISOString(),
          dataUri: await fetchImageDataUri(p.fileKey, orgId, "claim-packet.photo"),
        }))
      );
      if (sigRow) {
        const [consignor, pickupDriver, consignee] = await Promise.all([
          sigRow.consignorSignatureKey ? fetchImageDataUri(sigRow.consignorSignatureKey, orgId, "claim-packet.signature") : null,
          sigRow.pickupDriverSignatureKey ? fetchImageDataUri(sigRow.pickupDriverSignatureKey, orgId, "claim-packet.signature") : null,
          sigRow.consigneeSignatureKey ? fetchImageDataUri(sigRow.consigneeSignatureKey, orgId, "claim-packet.signature") : null,
        ]);
        signatures.consignor = consignor;
        signatures.pickupDriver = pickupDriver;
        signatures.consignee = consignee;
      }
    }
  }

  return {
    status: "ok",
    vm: {
      claim: read.claim,
      links: read.links,
      costs: read.costs,
      netCostCents: read.netCostCents,
      evidence,
      frameArt,
      photos,
      signatures,
      generatedAt: new Date().toISOString(),
    },
  };
}
