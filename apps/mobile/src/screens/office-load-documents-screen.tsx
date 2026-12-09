import { memo, useCallback, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FlashList } from '@shopify/flash-list';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import {
  ActionRow, FieldAction, FieldAlert, FieldPressable, FieldScreen,
  mobileLayout, mobileRadius, mobileSpacing, mobileTypography, useMobilePalette,
} from '@/design';
import { useApp } from '@/providers/app-provider';
import { usePullToRefresh } from '@/lib/use-pull-to-refresh';
import { officeLoadDocumentsKey, readOfficeLoadDocuments } from '@/lib/office-load-documents';
import { openOfficeDocument, pickAndAttachOfficeDocument } from '@/lib/office-document-files';
import {
  officeDocumentAccess, officeDocumentFailureMessage, officeDocumentLabel, officeDocumentMeta,
  type OfficeDocumentKind, type OfficeLoadDocument,
} from '@/lib/office-load-documents-contract';

export function OfficeLoadDocumentsScreen({ loadId }: { loadId: string }) {
  const { authenticationKey, profile, isDemo } = useApp();
  if (!officeDocumentAccess(profile.role).view || isDemo || !authenticationKey) {
    return (
      <FieldScreen contentContainerStyle={styles.content}>
        <FieldAlert title="Documents unavailable" detail={isDemo
          ? 'Load documents require a live workspace.'
          : 'Open load documents with an office account.'} />
      </FieldScreen>
    );
  }
  // Transient upload/view state must never survive a load, account, or workspace switch.
  return <OfficeDocuments key={`${authenticationKey}:${loadId}`} loadId={loadId} authenticationKey={authenticationKey} />;
}

function OfficeDocuments({ loadId, authenticationKey }: { loadId: string; authenticationKey: string }) {
  const palette = useMobilePalette();
  const queryClient = useQueryClient();
  const { profile, getLoad } = useApp();
  const [kind, setKind] = useState<OfficeDocumentKind>('evidence');
  const [uploadStage, setUploadStage] = useState<'choosing' | 'uploading'>('choosing');
  const scope = { userId: profile.id, orgId: profile.organizationId };
  const load = getLoad(loadId);
  const query = useQuery({
    queryKey: officeLoadDocumentsKey(authenticationKey, loadId),
    queryFn: () => readOfficeLoadDocuments(scope, loadId),
  });
  const pull = usePullToRefresh(query.refetch);
  const upload = useMutation({
    mutationFn: () => {
      setUploadStage('choosing');
      return pickAndAttachOfficeDocument(scope, loadId, kind, () => setUploadStage('uploading'));
    },
    retry: false,
    onSettled: async () => {
      // A response can be lost after attach committed; ratecon review also changes load queues.
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: officeLoadDocumentsKey(authenticationKey, loadId) }),
        queryClient.invalidateQueries({ queryKey: ['mobile-loads'] }),
        queryClient.invalidateQueries({ queryKey: ['mobile-trip-work'] }),
      ]);
    },
  });
  const open = useMutation({
    mutationFn: (document: OfficeLoadDocument) => openOfficeDocument(scope, loadId, document),
    retry: false,
  });
  const { mutate: openDocument } = open;
  const onDocumentOpen = useCallback((document: OfficeLoadDocument) => openDocument(document), [openDocument]);
  const busy = upload.isPending || open.isPending;
  const renderDocument = useCallback(({ item }: { item: OfficeLoadDocument }) => (
    <DocumentRow document={item} disabled={busy} onOpen={onDocumentOpen} />
  ), [busy, onDocumentOpen]);
  const canAttach = officeDocumentAccess(profile.role).attach;
  return (
    <View style={[styles.screen, { backgroundColor: palette.canvas }]}>
      <FlashList
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={styles.content}
        data={query.data?.documents ?? []}
        keyExtractor={(document) => document.id}
        renderItem={renderDocument}
        refreshing={pull.refreshing}
        onRefresh={pull.onRefresh}
        ListHeaderComponent={
          <View style={styles.header}>
            <View style={styles.identity}>
              <Text accessibilityRole="header" style={[mobileTypography.title, { color: palette.ink }]}>
                {load?.loadNumber ?? 'Load documents'}
              </Text>
              {load?.customerName ? <Text style={[mobileTypography.meta, { color: palette.muted }]}>{load.customerName}</Text> : null}
              <Text style={[mobileTypography.meta, { color: palette.muted }]}>Rate confirmations, bills of lading, and supporting evidence.</Text>
            </View>
            {canAttach ? (
              <View style={styles.section}>
                <Text accessibilityRole="header" style={[mobileTypography.sectionTitle, { color: palette.ink }]}>Attach a document</Text>
                <View accessibilityRole="radiogroup" accessibilityLabel="Document type" style={styles.choices}>
                  {([['evidence', 'Other evidence'], ['ratecon', 'Rate confirmation']] as const).map(([value, label]) => (
                    <FieldPressable
                      key={value} accessibilityRole="radio" accessibilityLabel={label}
                      accessibilityState={{ checked: kind === value, disabled: busy }} disabled={busy}
                      onPress={() => setKind(value)}
                      restColor={kind === value ? palette.selectedChip : palette.surfaceMuted}
                      style={styles.choice}>
                      <Text style={[mobileTypography.bodyStrong, { color: kind === value ? palette.onSelectedChip : palette.ink }]}>{label}</Text>
                    </FieldPressable>
                  ))}
                </View>
                <Text style={[mobileTypography.meta, { color: palette.muted }]}>
                  PDF, JPEG, PNG, or WebP · up to 10 MB. Choosing a file attaches it to this load.
                </Text>
                <FieldAction disabled={busy} label={upload.isPending
                  ? uploadStage === 'uploading' ? 'Attaching document…' : 'Choosing document…'
                  : 'Choose and attach file'} onPress={() => upload.mutate()} />
              </View>
            ) : null}
            {upload.isError ? <FieldAlert title="Attachment needs attention" tone="danger" detail={officeDocumentFailureMessage(upload.error, 'upload')} /> : null}
            {upload.isSuccess && upload.data ? (
              <Text accessibilityLiveRegion="polite" style={[mobileTypography.body, { color: palette.ink }]}>
                Attached {upload.data.filename}.{upload.data.needsReview ? ' This document needs office review.' : ''}
              </Text>
            ) : null}
            {open.isError ? <FieldAlert title="Document unavailable" tone="danger" detail={officeDocumentFailureMessage(open.error, 'open')} /> : null}
            {open.isPending ? (
              <View accessibilityLiveRegion="polite" style={styles.loading}>
                <ActivityIndicator color={palette.action} />
                <Text style={[mobileTypography.meta, { color: palette.muted }]}>Opening document…</Text>
              </View>
            ) : null}
            {query.isError ? (
              <View style={styles.section}>
                <FieldAlert title="Documents unavailable" tone="danger" detail={officeDocumentFailureMessage(query.error, 'list')} />
                <FieldAction label="Refresh documents" tone="secondary" onPress={() => void query.refetch()} />
              </View>
            ) : null}
            <Text accessibilityRole="header" style={[mobileTypography.sectionTitle, { color: palette.ink }]}>Documents</Text>
          </View>
        }
        ListEmptyComponent={query.isPending ? (
          <View style={styles.loading}><ActivityIndicator color={palette.action} /><Text style={[mobileTypography.meta, { color: palette.muted }]}>Loading documents…</Text></View>
        ) : !query.isError ? <Text style={[mobileTypography.body, { color: palette.muted }]}>No documents attached yet.</Text> : null}
      />
    </View>
  );
}

const DocumentRow = memo(function DocumentRow({ document, disabled, onOpen }: {
  document: OfficeLoadDocument; disabled: boolean; onOpen: (document: OfficeLoadDocument) => void;
}) {
  const label = officeDocumentLabel(document);
  return <ActionRow accessibilityLabel={`Open ${label}. ${officeDocumentMeta(document)}`} disabled={disabled} title={label}
    detail={officeDocumentMeta(document)} onPress={() => onOpen(document)} />;
});

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { paddingHorizontal: mobileLayout.screenGutter, paddingTop: mobileSpacing[4], paddingBottom: mobileLayout.bottomClearance },
  header: { gap: mobileLayout.sectionGap, paddingBottom: mobileSpacing[4] },
  identity: { gap: mobileSpacing[2] },
  section: { gap: mobileSpacing[3] },
  loading: { flexDirection: 'row', alignItems: 'center', gap: mobileSpacing[3] },
  choices: { gap: mobileSpacing[2] },
  choice: { minHeight: 48, borderRadius: mobileRadius.control, padding: mobileSpacing[3], justifyContent: 'center' },
});
