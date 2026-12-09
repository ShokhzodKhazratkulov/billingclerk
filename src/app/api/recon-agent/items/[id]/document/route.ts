/**
 * Reconciliation "Open original" — GET /api/recon-agent/items/[id]/document
 *
 * A human opens the raw .eml behind ANY recon card. ADMIN ONLY. The CARD ID is
 * the ONLY client input (IDOR class, audit #1): we NEVER accept a
 * fileKey/documentId from the client. The route:
 *   1. loads the `InboxItem` by id, org-scoped (withOrg), and verifies
 *      `sourceAgent = "recon"`;
 *   2. resolves the source Document id SERVER-SIDE (never a client value), two ways:
 *      a. proposedArgs.documentId — the needs-review card path (the raw .eml was
 *         archived when the email zero-yielded);
 *      b. FALLBACK — when documentId is absent, proposedArgs.evidenceId
 *         (server-trusted): resolve that PaymentEvidence row org-scoped → its
 *         sourceDocumentId. This lets a mark-paid/short-pay card that matched
 *         real evidence open the same archived original.
 *   3. resolves the Document row org-scoped, verifies its key is in THIS org's
 *      namespace (isOrgNamespacedKey — row-scope ≠ pointer-scope: a card could
 *      point at another org's object in the shared bucket);
 *   4. redirects (302) to a short-lived presigned getDocumentUrl.
 * Any miss → 404 (an out-of-namespace pointer is a data-integrity alarm → captureError).
 *
 * R11 MOVED THIS FROM `/api/recon-agent/actions/[id]/document`, and the path
 * change is not cosmetic: the id in it is no longer an `AgentAction` id, it is an
 * `InboxItem` id. Leaving the old path in place would have made a stale bookmark
 * silently 404 on a card that exists, with nothing saying why. Everything else —
 * the admin gate, the server-side document resolution, the org-namespace check
 * on the key, the short presign — is unchanged, because none of it was ever
 * about which table the card lived in.
 *
 * Thin route: auth → load card → resolve doc id (payload doc / evidence → sourceDoc,
 * org-scoped) → resolve doc (org + namespace checked) → redirect.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";
import { getDocumentUrl, isOrgNamespacedKey } from "@/lib/storage";
import { RECON_SOURCE_AGENT } from "@/lib/recon-agent/constants";
import { resolveReconCardDocumentId } from "@/lib/recon-agent/card-document";

export const runtime = "nodejs";

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const org = await requireRole(["admin"]);
  if (org instanceof NextResponse) return org;

  const { id } = await params;
  if (!id || typeof id !== "string") {
    return NextResponse.json({ error: "item id required" }, { status: 400 });
  }

  try {
    // Load the card, org-scoped. The card id is the ONLY input — never a client fileKey.
    const card = await withOrg(org.orgId, (tx) =>
      tx.inboxItem.findFirst({
        where: { orgId: org.orgId, id, sourceAgent: RECON_SOURCE_AGENT },
        select: { proposedArgs: true },
      })
    );
    if (!card) return NextResponse.json({ error: "Card not found" }, { status: 404 });

    // Resolve the source Document id SERVER-SIDE (never a client value).
    const documentId = await withOrg(org.orgId, (tx) =>
      resolveReconCardDocumentId(card.proposedArgs, org.orgId, tx)
    );
    if (!documentId) {
      return NextResponse.json({ error: "No original document on this card" }, { status: 404 });
    }

    // Resolve the Document row org-scoped → its R2 key.
    const doc = await withOrg(org.orgId, (tx) =>
      tx.document.findFirst({ where: { orgId: org.orgId, id: documentId }, select: { key: true } })
    );
    if (!doc?.key) return NextResponse.json({ error: "Original document not found" }, { status: 404 });

    // Row-scope ≠ pointer-scope: the key itself must live in THIS org's namespace before we
    // ever presign it (shared-bucket cross-tenant read, audit #1). An out-of-namespace
    // pointer is a data-integrity alarm, not a routine miss.
    if (!isOrgNamespacedKey(doc.key, org.orgId)) {
      captureError(new Error("recon document key out of org namespace"), {
        scope: "api.recon-agent.document.namespace",
        extra: { orgId: org.orgId, itemId: id },
      });
      return NextResponse.json({ error: "Original document not found" }, { status: 404 });
    }

    const url = await getDocumentUrl(doc.key, 300); // short-lived presigned read
    return NextResponse.redirect(url, 302);
  } catch (e) {
    captureError(e, { scope: "api.recon-agent.document", extra: { itemId: id } });
    return NextResponse.json({ error: "Failed to open original document" }, { status: 500 });
  }
}
