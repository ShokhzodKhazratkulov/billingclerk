import type { PtiCommandKind } from './pti-store';

export function commandRequestId(
  kind: PtiCommandKind,
  requestId: string,
  entityId: string | null
): string {
  const raw =
    kind === 'submit-inspection' ? requestId : `${requestId}-photo-${entityId ?? ''}`;
  return raw.replace(/[^A-Za-z0-9._:-]/g, '_').slice(0, 120);
}
