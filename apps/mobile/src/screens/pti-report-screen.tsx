import { StyleSheet, Text, View } from 'react-native';
import { Image } from 'expo-image';
import { FieldAction, FieldAlert, FieldScreen, mobileLayout, mobileTypography, useMobilePalette } from '@/design';
import { useArchivePtiReport, usePtiReport } from '@/pti/pti-report';
import { SIGNATURE_PAPER } from '@/design/document-surface';

export function PtiReportScreen({ id }: { id: string }) {
  const query = usePtiReport(id);
  const archive = useArchivePtiReport(id);
  const palette = useMobilePalette();
  const report = query.data?.report;
  if (!report) return <FieldScreen><FieldAlert title={query.isLoading ? 'Loading inspection…' : 'Report unavailable'} detail={query.error?.message ?? 'Reconnect to view the saved report.'} /></FieldScreen>;
  const date = (stamp: string | null) => stamp ? new Date(stamp).toLocaleString(undefined, { timeZone: report.timeZone ?? undefined }) : 'Not recorded by this app version';
  const label = (sectionKey: string, itemKey: string) => report.sections.find((section) => section.key === sectionKey)?.items.find((item) => item.key === itemKey)?.label ?? itemKey;
  return <FieldScreen contentContainerStyle={styles.content}>
    <Text style={[mobileTypography.rowTitle, { color: palette.ink }]}>{report.driverName} · {report.equipmentLabel}</Text>
    <Text style={[mobileTypography.meta, { color: palette.muted }]}>{report.status}{report.archivedAt ? ' · Archived' : ''} · {report.safeToOperate ? 'Safe to operate' : 'Not safe to operate'}</Text>
    <View style={styles.group}>
      <Text style={{ color: palette.ink }}>Started: {date(report.startedAt)}</Text>
      <Text style={{ color: palette.ink }}>Completed: {date(report.completedAt)}</Text>
      <Text style={{ color: palette.ink }}>Signature captured: {date(report.clientSignedAt)}</Text>
      <Text style={{ color: palette.ink }}>Server received: {date(report.receivedAt)}</Text>
      <Text style={{ color: palette.muted }}>Carrier timezone: {report.timeZone ?? 'Not recorded'}</Text>
    </View>
    {report.locationException ? <FieldAlert title="Location exception authorized" detail={`${report.locationException.reason} · ${date(report.locationException.authorizedAt)}. The original GPS outcome remains ${report.locationStatus ?? 'unavailable'}.`} /> : report.locationStatus === 'captured'
      ? <Text style={{ color: palette.ink }}>GPS captured {date(report.locationCapturedAt)} · accuracy ±{Math.round(report.locationAccuracy ?? 0)} m</Text>
      : <FieldAlert title="Location needs review" detail={`GPS ${report.locationStatus ?? 'not recorded'}. This report preserves the actual outcome; dispatch can authorize a location exception.`} />}
    {report.lat !== null && report.lng !== null ? <>
      <Text style={{ color: palette.muted }}>{report.lat.toFixed(5)}, {report.lng.toFixed(5)} · device-captured location</Text>
    </> : null}
    {report.items.map((item) => <View style={styles.group} key={`${item.sectionKey}:${item.itemKey}`}>
      <Text style={[mobileTypography.rowTitle, { color: palette.ink }]}>{label(item.sectionKey, item.itemKey)} · {item.result}</Text>
      {item.note ? <Text style={{ color: palette.muted }}>{item.note}</Text> : null}
    </View>)}
    {report.signatureUrl ? <><Text style={{ color: palette.ink }}>Driver signature</Text><Image source={{ uri: report.signatureUrl }} contentFit="contain" style={styles.signature} accessibilityLabel="Saved driver signature" /></> : null}
    {report.photos.map((photo) => photo.url ? <Image key={photo.id} source={{ uri: photo.url }} contentFit="contain" style={styles.photo} accessibilityLabel={photo.sectionKey && photo.itemKey ? `Evidence for ${label(photo.sectionKey, photo.itemKey)}` : 'Inspection evidence'} /> : null)}
    <Text style={[mobileTypography.meta, { color: palette.muted }]}>Archive changes your history view. It preserves this report, today’s completion, carrier access and any open defects.</Text>
    <FieldAction disabled={archive.isPending} label={report.archivedAt ? 'Restore to history' : 'Archive report'} onPress={() => archive.mutate(!report.archivedAt)} />
    {archive.error ? <FieldAlert title="Archive was not changed" detail={archive.error.message} /> : null}
  </FieldScreen>;
}
const styles = StyleSheet.create({ content: { padding: mobileLayout.screenGutter, gap: 18, paddingBottom: mobileLayout.bottomClearance }, group: { gap: 6 }, signature: { height: 150, width: '100%', backgroundColor: SIGNATURE_PAPER }, photo: { aspectRatio: 4 / 3, width: '100%' } });
