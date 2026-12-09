/**
 * Company-logo upload (Phase 7 #4). Mirrors the driver-docs upload — a plain
 * object-store put (NOT /api/upload, which runs AI document parsing + is rate-limited for
 * AI spend). Validate + putDocument, return { fileKey }. The caller then PATCHes
 * /api/org with the returned logoKey so that route stays the single owner of the
 * DB write. Reads resolve the key via getDocumentUrl in the PDF header / UI.
 *
 * owner/admin only — branding is org-wide config, same tier as PATCH /api/org.
 * Image types only (a logo, not a PDF); smaller cap than driver docs.
 */
import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/db";
import { requireOrgSession } from "@/lib/require-auth";
import { requireRole } from "@/lib/require-role";
import { withOrg } from "@/lib/with-org";
import { logAction } from "@/lib/audit";
import { putDocument, getDocumentUrl, isStorageConfigured } from "@/lib/storage";
import { captureError } from "@/lib/observe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET → 302 to the caller's org logo (resolves logoKey → presigned URL). Any
 * member may view the logo (it's on every invoice); 404 if none set. Reads the
 * caller's OWN org (id = session.orgId), so no cross-tenant key access.
 */
export async function GET() {
  const org = await requireOrgSession();
  if (org instanceof NextResponse) return org;
  try {
    const row = await prisma.organization.findUnique({
      where: { id: org.orgId },
      select: { logoKey: true },
    });
    if (!row?.logoKey) {
      return NextResponse.json({ error: "No logo set" }, { status: 404 });
    }
    const url = await getDocumentUrl(row.logoKey);
    return NextResponse.redirect(url, 302);
  } catch (error) {
    captureError(error, { scope: "api.org.logo.GET", extra: { orgId: org.orgId } });
    return NextResponse.json({ error: "Failed to open logo" }, { status: 500 });
  }
}

// SVG is deliberately EXCLUDED: an uploaded SVG served inline is a stored-XSS
// vector. Raster logos only.
const ALLOWED_TYPES = ["image/png", "image/jpeg", "image/webp"];
const MAX_BYTES = 2 * 1024 * 1024; // 2MB — a logo, not a document

export async function POST(request: NextRequest) {
  const org = await requireRole(["owner", "admin"]);
  if (org instanceof NextResponse) return org;

  if (!isStorageConfigured()) {
    return NextResponse.json(
      { error: "File storage isn't configured. Ask an admin to enable uploads." },
      { status: 503 }
    );
  }

  try {
    const formData = await request.formData();
    const file = formData.get("file") as File | null;
    if (!file) {
      return NextResponse.json({ error: "No file provided" }, { status: 400 });
    }
    if (!ALLOWED_TYPES.includes(file.type)) {
      return NextResponse.json(
        { error: `Unsupported image type: ${file.type || "unknown"}. Use PNG, JPEG, or WebP.` },
        { status: 400 }
      );
    }
    if (file.size > MAX_BYTES) {
      return NextResponse.json({ error: "Logo too large (max 2MB)" }, { status: 400 });
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    const now = new Date();
    // Tenant-namespaced so one org's logo never shares a path with another's.
    const datePrefix = `org-branding/${org.orgId}/${now.getUTCFullYear()}`;
    const fileKey = await putDocument(buffer, {
      filename: file.name,
      contentType: file.type,
      datePrefix,
    });

    // Persist the key HERE, server-side, on the caller's own org — the client
    // never names a logoKey (that would be a cross-tenant IDOR). This route
    // minted the key + knows the org from the session, so it owns the write.
    await prisma.organization.update({
      where: { id: org.orgId },
      data: { logoKey: fileKey },
    });
    await withOrg(org.orgId, (tx) =>
      logAction(
        org,
        {
          action: "org.logo.update",
          entityType: "Organization",
          entityId: org.orgId,
          route: "POST /api/org/logo",
        },
        tx
      )
    );

    return NextResponse.json({ fileKey, filename: file.name, contentType: file.type });
  } catch (error) {
    captureError(error, { scope: "api.org.logo.upload", extra: { orgId: org.orgId } });
    return NextResponse.json({ error: "Failed to upload logo. Try again." }, { status: 500 });
  }
}
