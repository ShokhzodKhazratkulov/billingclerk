import { requireOfficePage } from "@/lib/require-office-page";
/**
 * `/inbox` — driver<->dispatch messages (owner ruling 2026-09-10). Office
 * users (owner/admin/dispatcher) read and answer messages that today exist
 * only inside the Haulspan mobile app's Inbox tab; there is no web reader
 * for them until this page. The OLD decision queue that used to live at this
 * URL is moving to `/decisions` on a sibling branch.
 *
 * A SERVER component gating on the SAME roles the API this page feeds from
 * enforces (`operationsInboxViewRoles()`, `@/lib/operations-inbox/contract`)
 * — two enforcement points that disagree are worse than one (the weaker one
 * is the one users find; see docs/DEFECT_LOG.md C-2 and the identical note
 * on the decision-queue's own `page.tsx`, which this mirrors).
 *
 * `force-dynamic` is load-bearing: without it Next would statically
 * prerender this at BUILD time and bake one tenant's session state into HTML
 * served to every visitor.
 *
 * A session or role that does not pass renders an EXPLICIT state, never a
 * silent fallback to some other surface.
 *
 * NO other files live under `src/app/inbox` — no `layout.tsx`, no nested
 * routes. `OperationsInboxSurface` (a client component) owns the whole page
 * body, including its own loading/error/empty states.
 */
import type { Metadata } from "next";
import Link from "next/link";
import { NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { operationsInboxViewRoles } from "@/lib/operations-inbox/contract";
import { OperationsInboxSurface } from "@/components/operations-inbox/operations-inbox-surface";
import { productPageTitle } from "@/brand/identity";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: productPageTitle("Inbox"),
};

export default async function OperationsInboxPage() {
  await requireOfficePage();
  const session = await requireRole(operationsInboxViewRoles());
  if (session instanceof NextResponse) {
    // 403 = a real member whose role is not on the list; anything else (401,
    // no active org) = we could not tell who is asking. Distinguished
    // because the two need different next steps, and "sign in" shown to
    // someone already signed in is its own small lie.
    const forbidden = session.status === 403;
    return (
      <main className="mx-auto max-w-lg px-6 py-24 text-center">
        <h1 className="[font-family:var(--font-haulspan-display)] text-2xl font-bold tracking-tight text-foreground">
          {forbidden ? "Messages are not available for your role" : "Sign in to see messages"}
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          {forbidden
            ? "Driver messages are available to owners, admins, and dispatchers. An owner or admin can change that in Settings → Team."
            : "No active organization could be resolved for this session. Sign in, or switch to an organization you are a member of."}
        </p>
        {forbidden && (
          // Transition affordance: bare /inbox was the money decision queue
          // for three weeks and, by owner ruling, is NOT redirected — an
          // accountant (decision-queue reader, not a message reader) landing
          // here on an old bookmark needs a real next step, not a dead end.
          <p className="mt-4 text-sm text-muted-foreground">
            Looking for the decision queue?{" "}
            <Link href="/decisions" className="font-medium text-primary underline underline-offset-2">
              It moved to Decisions.
            </Link>
          </p>
        )}
      </main>
    );
  }

  return <OperationsInboxSurface />;
}
