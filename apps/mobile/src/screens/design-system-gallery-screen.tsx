import { useState } from 'react';
import { StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { Redirect } from 'expo-router';
import {
  ACCESSIBILITY_LAYOUT_SCALE,
  CameraEvidenceCapture,
  ChoiceChipGroup,
  DamageAnnotation,
  EvidenceGrid,
  FieldAction,
  ExceptionDisclosureRow,
  FieldAlert,
  FieldFormSheet,
  FieldScreen,
  FieldTextInput,
  InstrumentLabel,
  LoadVehicleRow,
  MoneyDisplay,
  ScreenIdentityHeader,
  SectionHeader,
  SignatureField,
  StopTimeline,
  StoredSignature,
  StatusIndicator,
  SyncStatusBanner,
  VehicleProgressStrip,
  confirmDestructiveAction,
  mobileLayout,
  mobileRadius,
  useMobilePalette,
} from '@/design';
import { cents } from '@/domain/format';
import { mobileRoutes } from '@/navigation/routes';
import { useApp } from '@/providers/app-provider';

export function DesignSystemGalleryScreen() {
  const palette = useMobilePalette();
  const { fontScale } = useWindowDimensions();
  const { isDemo, loads } = useApp();
  const accessibilityLayout = fontScale >= ACCESSIBILITY_LAYOUT_SCALE;
  const [conditions, setConditions] = useState<string[]>(['Rain']);
  const [markers, setMarkers] = useState([
    { code: 'S', id: 'scratch-1', x: 0.37, y: 0.44 },
  ]);
  const [sheetVisible, setSheetVisible] = useState(false);

  if (!isDemo) return <Redirect href={mobileRoutes.more} />;

  return (
    <FieldScreen contentContainerStyle={styles.content}>
      <ScreenIdentityHeader
        accessibilityLayout={accessibilityLayout}
        badgeLabel="Phase 3"
        badgeTone="action"
        eyebrow="Haulspan mobile system"
        subtitle="Approved field-instrument patterns, rendered from the mobile-owned semantic contract."
        title="System gallery"
      />

      <View style={styles.section}>
        <SectionHeader
          accessibilityLayout={accessibilityLayout}
          detail="Light + Dark"
          title="Operational color"
        />
        <View style={styles.statuses}>
          <StatusIndicator label="Assigned" tone="info" />
          <StatusIndicator label="Delivered" tone="success" />
          <StatusIndicator label="At risk" tone="warning" />
          <StatusIndicator label="Failed" tone="danger" />
          <StatusIndicator label="Draft" />
        </View>
      </View>

      <View style={styles.section}>
        <SectionHeader
          accessibilityLayout={accessibilityLayout}
          detail="Queue + risk"
          title="Load and vehicle row"
        />
        {loads[0] ? (
          <LoadVehicleRow
            accessibilityLayout={accessibilityLayout}
            load={loads[0]}
            money={loads[0].grossRateCents}
            onOpen={ignoreOpen}
            showDriver
          />
        ) : (
          <FieldAlert
            detail="The gallery has no demo load to render."
            title="Load state unavailable"
            tone="danger"
          />
        )}
      </View>

      <View style={styles.section}>
        <SectionHeader
          accessibilityLayout={accessibilityLayout}
          detail="Derived from the manifest, never a fixed nine"
          title="Vehicle progress"
        />
        <VehicleProgressStrip
          accessibilityLayout={accessibilityLayout}
          confirmed={3}
          locallyAccounted={0}
          total={9}
          waived={0}
        />
        {/* The state that only exists in a garage: signed here, not yet sent. */}
        <VehicleProgressStrip
          accessibilityLayout={accessibilityLayout}
          confirmed={1}
          locallyAccounted={2}
          total={9}
          waived={1}
        />
        <VehicleProgressStrip
          accessibilityLayout={accessibilityLayout}
          confirmed={0}
          locallyAccounted={0}
          total={0}
          waived={0}
        />
      </View>

      <View style={styles.section}>
        <SectionHeader
          accessibilityLayout={accessibilityLayout}
          detail="Clean stays quiet"
          title="Exception disclosure"
        />
        <ExceptionDisclosureRow
          subtitle="Nothing is holding this load"
          title="No exceptions"
          tone="clean"
        />
        <ExceptionDisclosureRow
          detail="Dispatch released the load without this vehicle."
          subtitle="1 vehicle"
          title="Released by dispatch"
          tone="warning"
        />
        <ExceptionDisclosureRow
          defaultExpanded
          detail="Terminal gate closed until 06:00. Nothing can be picked up before then."
          subtitle="Reported 09:00"
          title="Gate closed"
          tone="danger"
        />
      </View>

      <View style={styles.section}>
        <SectionHeader
          accessibilityLayout={accessibilityLayout}
          detail="Due + signed"
          title="Stop timeline"
        />
        <StopTimeline
          accessibilityLayout={accessibilityLayout}
          onCall={ignoreOpen}
          onRoute={ignoreOpen}
          stops={[
            {
              address: '1350 N Auto Mall Drive',
              date: 'Jul 26',
              evidenceState: 'Evidence due',
              id: 'gallery-pickup',
              kind: 'pickup',
              phoneAvailable: true,
              place: 'Columbus, OH',
            },
            {
              address: null,
              date: 'Jul 28',
              evidenceState: 'Evidence signed',
              id: 'gallery-delivery',
              kind: 'delivery',
              place: 'Richmond, VA',
            },
          ]}
        />
      </View>

      <View
        style={[
          styles.instrument,
          { backgroundColor: palette.instrumentDeep },
        ]}>
        <InstrumentLabel>NEXT REQUIRED ACTION</InstrumentLabel>
        <Text
          maxFontSizeMultiplier={1.7}
          style={[styles.instrumentTitle, { color: palette.instrumentInk }]}>
          Complete pickup evidence
        </Text>
        <Text
          maxFontSizeMultiplier={2}
          style={[
            styles.instrumentBody,
            { color: palette.instrumentDeepMuted },
          ]}>
          Six angles, damage review, and signer confirmation remain.
        </Text>
      </View>

      <View style={styles.section}>
        <SectionHeader
          accessibilityLayout={accessibilityLayout}
          detail="Integer cents"
          title="Money hierarchy"
        />
        <View
          style={[
            styles.moneyRow,
            accessibilityLayout && styles.moneyRowAccessibility,
            { borderColor: palette.line },
          ]}>
          <MoneyDisplay label="Gross rate" value={cents(125000)} />
          <View style={[styles.divider, { backgroundColor: palette.line }]} />
          <MoneyDisplay label="Collected" value={cents(0)} />
          <View style={[styles.divider, { backgroundColor: palette.line }]} />
          <MoneyDisplay label="Unavailable" value={null} />
        </View>
      </View>

      <View style={styles.section}>
        <SectionHeader
          accessibilityLayout={accessibilityLayout}
          detail="Empty + lifecycle"
          title="Evidence grid"
        />
        <EvidenceGrid accessibilityLayout={accessibilityLayout} items={[]} />
        <EvidenceGrid
          accessibilityLayout={accessibilityLayout}
          items={[
            { id: 'front', label: 'Front', state: 'queued' },
            { id: 'driver', label: 'Driver side', state: 'uploading' },
            { id: 'rear', label: 'Rear', state: 'synced' },
            { id: 'detail', label: 'Damage detail', state: 'failed' },
          ]}
        />
      </View>

      <View style={styles.section}>
        <SectionHeader
          accessibilityLayout={accessibilityLayout}
          detail="Editable + locked"
          title="Damage annotation"
        />
        <DamageAnnotation
          markers={markers}
          onAddMarker={(point) =>
            setMarkers((current) => [
              ...current,
              {
                code: 'D',
                id: `gallery-${current.length}`,
                ...point,
              },
            ])
          }
          onRemoveMarker={(markerId) =>
            setMarkers((current) => current.filter((marker) => marker.id !== markerId))
          }
        />
        <DamageAnnotation markers={markers} />
      </View>

      <View style={styles.section}>
        <SectionHeader
          accessibilityLayout={accessibilityLayout}
          detail="Permission-aware"
          title="Camera evidence"
        />
        <CameraEvidenceCapture
          accessibilityLayout={accessibilityLayout}
          label="Front"
          onCaptured={ignoreCapture}
          palette={palette}
        />
      </View>

      <View style={styles.section}>
        <SectionHeader
          accessibilityLayout={accessibilityLayout}
          detail="Queued to failed"
          title="Offline and sync"
        />
        <SyncStatusBanner
          message="No signal. Evidence remains durable."
          onSync={ignoreAction}
          pending={4}
          status="offline"
          synced={2}
        />
        <SyncStatusBanner pending={3} status="queued" synced={2} />
        <SyncStatusBanner pending={2} status="syncing" synced={3} />
        <SyncStatusBanner pending={0} status="synced" synced={6} />
        <SyncStatusBanner
          message="One upload failed without losing the local file."
          onSync={ignoreAction}
          pending={1}
          status="failed"
          synced={5}
        />
      </View>

      <View style={styles.section}>
        <SectionHeader
          accessibilityLayout={accessibilityLayout}
          detail="Normal + error"
          title="Fields and choices"
        />
        <FieldTextInput label="Signer full name" placeholder="Full legal name" />
        <FieldTextInput
          error="A full legal name is required."
          label="Signer full name"
          placeholder="Full legal name"
        />
        <ChoiceChipGroup
          label="Inspection conditions"
          onChange={setConditions}
          options={[
            { label: 'Dark', value: 'Dark' },
            { label: 'Rain', value: 'Rain' },
            { label: 'Snow', value: 'Snow' },
          ]}
          values={conditions}
        />
      </View>

      <View style={styles.section}>
        <SectionHeader
          accessibilityLayout={accessibilityLayout}
          detail="Empty + stored"
          title="Signature capture"
        />
        <SignatureField label="Consignee signature" palette={palette} />
        <StoredSignature label="Consignee signature saved offline" />
      </View>

      <View style={styles.section}>
        <SectionHeader accessibilityLayout={accessibilityLayout} title="System states" />
        <FieldAlert
          detail="Showing the last durable queue while the connection recovers."
          title="Offline data"
        />
        <FieldAlert
          detail="The upload is queued and can be retried independently."
          title="Evidence waiting"
          tone="info"
        />
        <FieldAlert
          detail="The signature could not be persisted. No completion was recorded."
          title="Completion blocked"
          tone="danger"
        />
      </View>

      <View style={styles.section}>
        <SectionHeader
          accessibilityLayout={accessibilityLayout}
          detail="52 pt controls"
          title="Actions"
        />
        <FieldAction
          haptic="confirmation"
          label="Continue inspection"
          onPress={ignoreAction}
        />
        <FieldAction label="Review later" tone="secondary" />
        <FieldAction
          label="Delete evidence"
          onPress={() =>
            confirmDestructiveAction({
              confirmLabel: 'Delete',
              message: 'This gallery action demonstrates the native destructive confirmation.',
              onConfirm: ignoreAction,
              title: 'Delete evidence?',
            })
          }
          tone="destructive"
        />
        <FieldAction disabled label="Waiting for upload" />
        <FieldAction
          label="Open form sheet"
          onPress={() => setSheetVisible(true)}
          tone="secondary"
        />
      </View>

      <FieldFormSheet
        onClose={() => setSheetVisible(false)}
        subtitle="Native form-sheet presentation"
        title="Inspection exception"
        visible={sheetVisible}>
        <FieldTextInput
          label="Reason"
          multiline
          placeholder="Describe the access or evidence issue"
        />
        <FieldAction label="Save exception" onPress={() => setSheetVisible(false)} />
      </FieldFormSheet>
    </FieldScreen>
  );
}

function ignoreAction() {}
function ignoreOpen(_id: string) {}
async function ignoreCapture(_uri: string) {}

const styles = StyleSheet.create({
  content: {
    paddingHorizontal: mobileLayout.screenGutter,
    paddingTop: 10,
    paddingBottom: mobileLayout.bottomClearance,
    gap: mobileLayout.sectionGap,
  },
  section: { gap: 12 },
  statuses: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  instrument: {
    borderRadius: mobileRadius.card,
    borderCurve: 'continuous',
    padding: 18,
    gap: 10,
  },
  instrumentTitle: {
    fontSize: 24,
    fontWeight: '800',
    letterSpacing: -0.45,
  },
  instrumentBody: { fontSize: 13, fontWeight: '600' },
  moneyRow: {
    minHeight: 82,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'stretch',
    justifyContent: 'space-between',
    gap: 12,
    paddingVertical: 13,
  },
  moneyRowAccessibility: { flexDirection: 'column' },
  divider: { width: StyleSheet.hairlineWidth },
});
