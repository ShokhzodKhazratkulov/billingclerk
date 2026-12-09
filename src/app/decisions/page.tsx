import { requireOfficePage } from "@/lib/require-office-page";
/**
 * `/decisions` — the web decision queue's URL.
 *
 * Owner ruling D10 originally placed this surface at `/inbox`. A 2026-09-10
 * owner ruling renames the surface to `/decisions` and reassigns `/inbox` to
 * driver↔dispatch messages, built in a sibling slice — so this route must
 * never redirect from or to `/inbox`.
 *
 * A SERVER component, and the pipeline-health verdict is resolved HERE rather
 * than in the client tree. That is the whole point of the read-path dead-man: it
 * is in the first paint's HTML, it needs no client fetch to succeed, and it
 * needs no writer to exist yet (`InboxSignal` ships with no producer until a
 * sibling PR — with zero closed observation windows the verdict is `unknown`,
 * which BLOCKS, because "nobody has ever measured whether intake works" is not
 * reassuring). A banner that waited for a client fetch would be silent for
 * exactly as long as the page was broken.
 *
 * `force-dynamic` is load-bearing, not boilerplate: without it Next would
 * statically prerender this at BUILD time and bake one tenant's health verdict
 * (and one instant) into the HTML for everyone.
 *
 * THE PAGE GATES ON THE SAME ROLES AS THE API IT FEEDS FROM
 * (`INBOX_VIEW_ROLES`, `src/lib/inbox/access.ts`) — a 2026-08-18 panel finding.
 * It previously resolved only a SESSION, so a `driver` or `readonly` member
 * reached a page that ran a tenant database query and rendered a health banner,
 * and only then watched every one of its fetches 403. Two enforcement points
 * that disagree are worse than one: the weaker one is the one users find.
 *
 * A SESSION OR ROLE THAT DOES NOT PASS RENDERS AN EXPLICIT STATE, never a silent
 * fallback to some other surface. The page being replaced fell back to the
 * legacy inbox in that case, which is how a cutover pretends to have happened.
 *
 * NO `layout.tsx` IS ADDED HERE, AT THIS LEVEL. The real tree is this page.tsx
 * plus `evidence/layout.tsx` (carries the Evidence tab's `metadata`, since its
 * sibling `evidence/page.tsx` is a `"use client"` component and cannot export
 * metadata directly) and `evidence/page.tsx` itself. Both evidence files were
 * built on the sibling branch `feat/inbox-r12-evidence-surface`; this page is a
 * server component and can carry its own `metadata` at this level, so the two
 * branches touch disjoint files and merge without a conflict.
 */
import type { Metadata } from "next";
import { NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { inboxViewRoles } from "@/lib/inbox/access";
import { readPipelineHealth } from "@/lib/inbox/pipeline-health";
import { InboxSurface } from "@/components/inbox/inbox-surface";
import { productPageTitle } from "@/brand/identity";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: productPageTitle("Decisions"),
};

export default async function DecisionsPage() {
  await requireOfficePage();
  const session = await requireRole(inboxViewRoles());
  if (session instanceof NextResponse) {
    // 403 = a real member whose role is not on the list; anything else (401, no
    // active org) = we could not tell who is asking. Distinguished because the
    // two need different next steps, and "sign in" shown to someone already
    // signed in is its own small lie.
    const forbidden = session.status === 403;
    return (
      <main className="mx-auto max-w-lg px-6 py-24 text-center">
        <h1 className="[font-family:var(--font-haulspan-display)] text-2xl font-bold tracking-tight text-foreground">
          {forbidden ? "Decisions are not available for your role" : "Sign in to see decisions"}
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          {forbidden
            ? "Your role does not include access to the decision queue. An owner or admin can change that in Settings → Team."
            : "No active organization could be resolved for this session. Sign in, or switch to an organization you are a member of."}
        </p>
      </main>
    );
  }

  const health = await readPipelineHealth(session.orgId, new Date());
  return <InboxSurface health={health} />;
}
