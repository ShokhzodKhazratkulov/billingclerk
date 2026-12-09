import { useEffect, useState } from 'react';
import { apiRequestWithDeadline } from './api';
import { loadsSchema } from './schemas';
import type { MobileLoad } from '@/domain/types';

export async function searchArchiveLoads(
  query: string,
  localLoads: MobileLoad[]
): Promise<MobileLoad[]> {
  const trimmed = query.trim();
  if (trimmed.length < 2) return [];
  const res = await apiRequestWithDeadline(
    `/api/mobile/v1/loads?q=${encodeURIComponent(trimmed)}`,
    loadsSchema
  );
  const localIds = new Set(localLoads.map((load) => load.id));
  return (res.loads as unknown as MobileLoad[]).filter(
    (load) => !localIds.has(load.id)
  );
}

export function useLoadArchiveSearch(query: string, localLoads: MobileLoad[]) {
  const [archiveLoads, setArchiveLoads] = useState<MobileLoad[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);

  const trimmed = query.trim();

  useEffect(() => {
    if (trimmed.length < 2) {
      const resetTimer = setTimeout(() => {
        setArchiveLoads([]);
        setIsSearching(false);
        setHasSearched(false);
      }, 0);
      return () => clearTimeout(resetTimer);
    }

    const timer = setTimeout(async () => {
      setIsSearching(true);
      try {
        const nonLocal = await searchArchiveLoads(trimmed, localLoads);
        setArchiveLoads(nonLocal);
        setHasSearched(true);
      } catch {
        // Offline or transport error — keep local results
        setArchiveLoads([]);
      } finally {
        setIsSearching(false);
      }
    }, 350);

    return () => clearTimeout(timer);
  }, [trimmed, localLoads]);

  return {
    archiveLoads,
    isSearching,
    hasSearched,
  };
}
