import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from '@/lib/api';
import { useApp } from '@/providers/app-provider';
import { ptiHistoryQueryKey, ptiTodayQueryKey } from './use-pti';

export const ptiReportSchema = z.object({ report: z.object({
  id: z.string(), driverName: z.string(), equipmentLabel: z.string().nullable(), type: z.string(), shiftDate: z.string(), timeZone: z.string().nullable(),
  startedAt: z.string(), completedAt: z.string(), clientSignedAt: z.string().nullable(), receivedAt: z.string(),
  status: z.string(), safeToOperate: z.boolean(), archivedAt: z.string().nullable(), reportPurpose: z.string().nullable(),
  lat: z.number().nullable(), lng: z.number().nullable(), locationStatus: z.string().nullable(), locationAccuracy: z.number().nullable(), locationCapturedAt: z.string().nullable(),
  locationException: z.object({ reason: z.string(), authorizedAt: z.string() }).nullable(),
  signatureUrl: z.string().nullable(), photos: z.array(z.object({ id: z.string(), sectionKey: z.string().nullable(), itemKey: z.string().nullable(), url: z.string().nullable() })),
  sections: z.array(z.object({ key: z.string(), label: z.string(), items: z.array(z.object({ key: z.string(), label: z.string() })) })),
  items: z.array(z.object({ sectionKey: z.string(), itemKey: z.string(), result: z.string(), note: z.string().nullable() })),
}) });

export function usePtiReport(id: string) {
  const { profile } = useApp();
  return useQuery({ queryKey: ['pti-report', profile.id, profile.organizationId, id], queryFn: () => apiRequest(`/api/mobile/v1/pti/reports/${encodeURIComponent(id)}`, ptiReportSchema), enabled: Boolean(id), staleTime: 60_000 });
}
export function useArchivePtiReport(id: string) {
  const client = useQueryClient();
  const { profile } = useApp();
  return useMutation({
    mutationFn: (archived: boolean) => apiRequest(`/api/mobile/v1/pti/reports/${encodeURIComponent(id)}`, z.object({ ok: z.literal(true) }), { method: 'PATCH', body: JSON.stringify({ archived }), headers: { 'Content-Type': 'application/json' } }),
    onSuccess: () => Promise.all([
      client.invalidateQueries({ queryKey: ['pti-report', profile.id, profile.organizationId, id] }),
      client.invalidateQueries({ queryKey: ptiHistoryQueryKey(profile.id, profile.organizationId) }),
      client.invalidateQueries({ queryKey: ptiTodayQueryKey(profile.id, profile.organizationId) }),
    ]),
  });
}
