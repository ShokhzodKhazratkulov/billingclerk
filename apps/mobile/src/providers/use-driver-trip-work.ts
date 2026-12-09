import { useQuery } from '@tanstack/react-query';
import type { AppRole } from '@/domain/types';
import { tripWorkSchema } from '@/lib/trip-work-schema';
import { cachedApiRequest } from '@/offline/snapshot';

export function useDriverTripWork(
  userId: string | null,
  role: AppRole | undefined,
  organizationId: string | null = null
) {
  return useQuery({
    queryKey: ['mobile-trip-work', userId, organizationId],
    queryFn: () => {
      if (!userId || !organizationId) {
        throw new Error('Authentication and an organization are required.');
      }
      return cachedApiRequest(
        `${userId}:${organizationId}:trip-work`,
        '/api/mobile/v1/work',
        tripWorkSchema
      );
    },
    enabled: userId !== null && organizationId !== null && role === 'driver',
  });
}
