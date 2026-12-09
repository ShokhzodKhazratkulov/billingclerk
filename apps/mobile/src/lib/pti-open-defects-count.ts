import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import { apiRequest } from '@/lib/api';
import { useApp } from '@/providers/app-provider';

/**
 * The open-PTI-defect count for the More screen's "PTI defects" shortcut
 * meta (B2-4d). Same query key as `pti-defects-screen.tsx`'s own query
 * (`['pti-open-defects']`) so the two share a react-query cache instead of
 * drifting — this module only reads the count, `pti-defects-screen.tsx` (a
 * different package's file) still owns the full defect list and repair flow.
 * Only the `id` field is needed here, so the schema stays a minimal subset of
 * that screen's full defect shape rather than duplicating it.
 */
const openDefectCountSchema = z.object({
  defects: z.array(z.object({ id: z.string() })),
});

const PTI_OPEN_DEFECTS_QUERY_KEY = ['pti-open-defects'] as const;

/** Mirrors `pti-defects-screen.tsx`'s own demo fixture: exactly one open
 *  defect (Truck 101 / Trailer 7, brake hose air leak). */
const DEMO_OPEN_DEFECT_COUNT = 1;

/**
 * `null` means "no count to show" (role not entitled, or still loading) —
 * the caller falls back to a description, never renders "null open".
 */
export function usePtiOpenDefectsCount(): number | null {
  const { isDemo, profile } = useApp();
  const allowed = profile.role === 'owner' || profile.role === 'admin';
  const query = useQuery({
    queryKey: PTI_OPEN_DEFECTS_QUERY_KEY,
    queryFn: () => apiRequest('/api/mobile/v1/pti/defects', openDefectCountSchema),
    enabled: allowed && !isDemo,
  });

  if (!allowed) return null;
  if (isDemo) return DEMO_OPEN_DEFECT_COUNT;
  return query.data?.defects.length ?? null;
}
