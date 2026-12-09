import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useInfiniteQuery } from '@tanstack/react-query';
import { externalInspectionTasksSchema, type ExternalInspectionTask } from '@billingclerk/shared/external-inspection/contract';
import { FieldAction, mobileTypography, useMobilePalette } from '@/design';
import { apiRequest } from '@/lib/api';
import { useApp } from '@/providers/app-provider';
import { ExternalInspectionCard } from './external-inspection-card';

/** Delivered work stays reachable when it leaves Today's active-load projection. */
export function ExternalInspectionInbox() {
  const palette = useMobilePalette();
  const { authenticationKey, isDemo, profile } = useApp();
  const role = profile.role;
  const [expanded, setExpanded] = useState(false);
  const query = useInfiniteQuery({
    queryKey: ['external-inspection-tasks', authenticationKey, 'follow-up'],
    enabled: !isDemo && authenticationKey !== null && role === 'driver',
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => apiRequest(`/api/mobile/v1/external-inspections${pageParam ? `?cursor=${encodeURIComponent(pageParam)}` : ''}`, externalInspectionTasksSchema),
    getNextPageParam: (page) => page.nextCursor,
    retry: 1,
  });
  const tasks: ExternalInspectionTask[] = query.data?.pages.flatMap((page) => page.tasks).filter((task) => task.latest?.response !== 'submitted') ?? [];
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = query;
  useEffect(() => {
    if (tasks.length === 0 && hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [tasks.length, hasNextPage, isFetchingNextPage, fetchNextPage]);
  if (isDemo || role !== 'driver') return null;
  if (!query.isError && tasks.length === 0 && !query.hasNextPage) return null;
  return <View style={styles.section}>
    <Text accessibilityRole="header" style={[mobileTypography.sectionTitle, { color: palette.ink }]}>Inspection follow-up</Text>
    {query.isError ? <>
      <Text accessibilityRole="alert" style={{ color: palette.dangerInk }}>Inspection follow-up could not refresh. Saved answers remain on this phone.</Text>
      <FieldAction tone="secondary" label="Retry inspection follow-up" onPress={() => { void query.refetch(); }} />
    </> : null}
    {tasks.length > 1 ? <FieldAction tone="secondary" label={expanded ? 'Show first inspection follow-up' : `Review all ${tasks.length} pending inspection answers`} onPress={() => setExpanded(!expanded)} /> : null}
    {(expanded ? tasks : tasks.slice(0, 1)).map((task, index) => <ExternalInspectionCard key={task.loadId} loadId={task.loadId}
      cargoInspectionPolicy={task.policy} status="Delivered" vehicleIds={task.vehicleIds}
      vehicleIdentities={task.vehicleIdentities}
      vehicleCount={task.vehicleCount} loadNumber={task.loadNumber} latest={task.latest} autoPrompt={index === 0} />)}
    {query.hasNextPage ? <FieldAction label="Load more inspection follow-up" tone="secondary" disabled={query.isFetchingNextPage} onPress={() => { void query.fetchNextPage(); }} /> : null}
  </View>;
}
const styles = StyleSheet.create({ section: { gap: 12 } });
