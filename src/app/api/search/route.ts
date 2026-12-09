import { NextRequest, NextResponse } from "next/server";
import { requireOrgSession } from "@/lib/require-auth";
import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";
import { checkRateLimit, rateLimitedResponse } from "@/lib/rate-limit";
import {
  emptySearchResult,
  normalizeSearchTerm,
  searchOrg,
} from "@/lib/search";

/**
 * GET /api/search?q=<term> — org-scoped, ranked, bounded global search.
 *
 * Backs the ⌘K command palette. Replaces the old "fetch the FULL loads +
 * customers + drivers tables into the browser and slice(0,8)" pattern — that
 * pulled thousands of rows over the wire on every palette open and did the
 * matching client-side. This does the match in Postgres (ILIKE via Prisma
 * `mode:"insensitive"`) and returns at most PER_GROUP rows per group, so the
 * payload is tiny and constant regardless of table size.
 *
 * Load/Customer/Driver are all RLS-governed (orgId + FORCE RLS + tenant_isolation,
 * enforced by rls-coverage.test.ts), so every read runs inside one withOrg tx —
 * the GUC is the DB-level floor and the explicit `where:{orgId}` is the
 * defense-in-depth pin. A caller can never see another tenant's rows here.
 *
 * Read-only + session-gated (any org member can search their own data), so no
 * requireRole and no audit write — this mirrors the GET on the sibling data
 * routes, which also log nothing on a read.
 */

export async function GET(request: NextRequest) {
  const org = await requireOrgSession();
  if (org instanceof NextResponse) return org;

  // Per-tenant sliding window. Fail-open (see rate-limit.ts) — a limiter outage
  // must never break search; the ceiling is generous (60/min) so real
  // debounced typing never trips it, only a scripted burst.
  const rl = await checkRateLimit("search", org.orgId);
  if (!rl.ok) return rateLimitedResponse(rl);

  try {
    const raw = new URL(request.url).searchParams.get("q") ?? "";
    const q = normalizeSearchTerm(raw);

    // An empty/whitespace-only query returns empty groups (not the whole table) —
    // the palette shows its static Pages/Actions until the user types something.
    if (!q) {
      return NextResponse.json(emptySearchResult());
    }

    const result = await withOrg(org.orgId, (tx) => searchOrg(tx, org.orgId, q));

    return NextResponse.json(result);
  } catch (error) {
    captureError(error, { scope: "api.search.GET" });
    return NextResponse.json({ error: "Search failed" }, { status: 500 });
  }
}
