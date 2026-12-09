import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { clientIp } from '@/lib/client-ip';
import { requireMobileContext } from '@/lib/mobile/context';
import {
  stopFeedbackSchema,
  submitStopExperienceFeedback,
  type StopFeedbackResult,
} from '@/lib/mobile/stop-feedback';
import { captureError } from '@/lib/observe';
import { withOrg } from '@/lib/with-org';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function failureResponse(result: Exclude<StopFeedbackResult, { ok: true }>) {
  switch (result.reason) {
    case 'not_found':
      return NextResponse.json({ error: 'Load not found' }, { status: 404 });
    case 'inspection_missing':
      return NextResponse.json(
        { error: 'The matching inspection could not be found.' },
        { status: 409 }
      );
    case 'inspection_unsigned':
      return NextResponse.json(
        { error: 'Required inspection signatures are not complete.' },
        { status: 409 }
      );
    case 'idempotency_collision':
      return NextResponse.json(
        { error: 'This request ID was already used for different feedback.' },
        { status: 409 }
      );
    case 'already_submitted':
      return NextResponse.json(
        { error: 'Feedback was already submitted for this stop.' },
        { status: 409 }
      );
  }
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const actor = await requireMobileContext();
  if (actor instanceof NextResponse) return actor;
  if (actor.role !== 'driver' || !actor.driverId) {
    return NextResponse.json(
      { error: 'Only the assigned driver can submit stop feedback.' },
      { status: 403 }
    );
  }

  const parsed = stopFeedbackSchema.safeParse(
    await request.json().catch(() => null)
  );
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? 'Invalid stop feedback' },
      { status: 400 }
    );
  }
  const { id } = await params;

  try {
    const result = await withOrg(actor.orgId, (tx) =>
      submitStopExperienceFeedback(
        actor,
        id,
        parsed.data,
        {
          ip: clientIp(request),
          userAgent: request.headers.get('user-agent') ?? undefined,
        },
        tx
      )
    );
    return result.ok ? NextResponse.json(result) : failureResponse(result);
  } catch (error) {
    captureError(error, {
      scope: 'api.mobile.loads.feedback.POST',
      extra: {
        orgId: actor.orgId,
        loadId: id,
        phase: parsed.data.phase,
      },
    });
    return NextResponse.json(
      { error: 'Failed to save stop feedback' },
      { status: 500 }
    );
  }
}
