import { useState } from 'react';
import { ScrollView, StyleSheet, Text } from 'react-native';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ChoiceChipGroup, FieldAction, FieldAlert, FieldFormSheet, mobileSpacing, mobileTypography, useMobilePalette } from '@/design';
import type { MobileLoad } from '@/domain/types';
import { useApp } from '@/providers/app-provider';
import { LOAD_EDITOR_INVALIDATION_KEYS } from '@/lib/load-editor';
import { officeLoadStatusSchema, updateOfficeLoadStatus, type OfficeLoadStatus } from '@/lib/office-load-status';

export function OfficeLoadStatusSheet({ load, onClose }: { load: MobileLoad; onClose: () => void }) {
  const { profile } = useApp();
  const palette = useMobilePalette();
  const queryClient = useQueryClient();
  const initial = officeLoadStatusSchema.safeParse(load.status);
  const [status, setStatus] = useState<OfficeLoadStatus>(initial.success ? initial.data : 'Pending');
  const mutation = useMutation({
    mutationFn: () => updateOfficeLoadStatus({ userId: profile.id, orgId: profile.organizationId }, load.id, status),
    retry: false,
    networkMode: 'always',
    onSettled: async () => {
      await Promise.all(LOAD_EDITOR_INVALIDATION_KEYS.map((key) => queryClient.invalidateQueries({ queryKey: [key] })));
    },
  });
  return (
    <FieldFormSheet visible title="Update load status" onClose={() => { if (!mutation.isPending) onClose(); }}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.content}>
      <Text style={[styles.copy, { color: palette.ink }]}>{load.loadNumber ?? 'Load'} · {load.customerName}</Text>
      <ChoiceChipGroup disabled={mutation.isPending} label="Load status" multiple={false}
        options={[{ label: 'Pending', value: 'Pending' }, { label: 'In transit', value: 'InTransit' }, { label: 'Delivered', value: 'Delivered' }] as const}
        values={[status]} onChange={(next) => { if (!mutation.isPending && next[0]) setStatus(next[0]); }} />
      <Text style={[styles.copy, { color: palette.muted }]}>
        {status === 'Delivered'
          ? 'Confirm delivery has been completed. This updates delivery and billing dates; existing inspection records are kept.'
          : 'Confirm the current status with the driver before saving.'}
      </Text>
      {mutation.isError ? <FieldAlert tone="danger" title="Status not confirmed" detail={mutation.error instanceof Error
        ? mutation.error.message : 'Refresh the load before trying again.'} /> : null}
      <FieldAction label={mutation.isPending ? 'Saving status…' : 'Confirm status'} disabled={mutation.isPending || status === load.status}
        onPress={() => mutation.mutate(undefined, { onSuccess: onClose })} />
      </ScrollView>
    </FieldFormSheet>
  );
}

const styles = StyleSheet.create({ copy: { ...mobileTypography.body }, content: { gap: mobileSpacing[4], paddingBottom: mobileSpacing[6] } });
