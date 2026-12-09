'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { requestJson } from './request-json';
import { loadsKey } from './load-keys';
import type { MobileCodCollection } from '@/lib/mobile/cod-contract';
export type CollectionReviewItem = { loadId: string; loadNumber: string | null; stage: string | null; dueCents: number | null; payer: string | null; instrument: string | null; report: MobileCodCollection | null };
export const collectionReviewKey = ['collection-review'] as const;
export function useCollections(loadId?: string) {
  return useQuery({ queryKey: [...collectionReviewKey, loadId ?? 'queue'], queryFn: () => requestJson<{ collections: CollectionReviewItem[] }>(`/api/collections${loadId ? `?loadId=${encodeURIComponent(loadId)}` : ''}`) });
}
export function useReviewCollection() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { loadId: string; requestId: string; action: 'reviewed' | 'follow_up'; note: string }) => requestJson('/api/collections', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) }),
    onSettled: async () => { await Promise.all([client.invalidateQueries({ queryKey: collectionReviewKey }), client.invalidateQueries({ queryKey: loadsKey })]); },
  });
}
