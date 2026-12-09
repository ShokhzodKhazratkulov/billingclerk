import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireRole } from '@/lib/require-role';
import { withOrg } from '@/lib/with-org';
import { readCollectionReviewTx, reviewCollectionTx } from '@/lib/collection-review';
import { captureError } from '@/lib/observe';
const schema = z.object({ loadId: z.string().min(1), requestId: z.string().min(1), action: z.enum(['reviewed', 'follow_up']), note: z.string().trim().max(500).optional() }).strict();
export async function GET(request: NextRequest) {
  const actor = await requireRole(['admin', 'accountant', 'dispatcher']);
  if (actor instanceof NextResponse) return actor;
  try {
    return NextResponse.json({ collections: await withOrg(actor.orgId, (tx) => readCollectionReviewTx(tx, actor.orgId, request.nextUrl.searchParams.get('loadId') || undefined)) });
  } catch (error) {
    captureError(error, { scope: 'api.collections.GET' });
    return NextResponse.json({ error: 'Could not load collection reports.' }, { status: 500 });
  }
}
export async function PATCH(request: NextRequest) {
  const actor = await requireRole(['admin', 'accountant']);
  if (actor instanceof NextResponse) return actor;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid review.' }, { status: 400 });
  try {
    const result = await withOrg(actor.orgId, (tx) => reviewCollectionTx(tx, actor, parsed.data));
    if (result.ok) return NextResponse.json(result);
    return NextResponse.json({ error: result.reason === 'stale' ? 'The driver amended this report. Refresh and review the latest version.' : result.reason === 'note_required' ? 'Describe the office follow-up.' : 'Collection report unavailable.', code: result.reason }, { status: result.reason === 'forbidden' ? 403 : result.reason === 'not_found' ? 404 : 409 });
  } catch (error) {
    captureError(error, { scope: 'api.collections.PATCH' });
    return NextResponse.json({ error: 'Could not save collection review.' }, { status: 500 });
  }
}
