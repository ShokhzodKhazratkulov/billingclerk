import { StyleSheet } from 'react-native';
import { mobileLayout, mobileRadius, mobileTypography, type MobilePalette } from '@/design';

export type InspectionPalette = MobilePalette;

export const inspectionStyles = StyleSheet.create({
  screen: { flex: 1 },
  loading: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 28, gap: 10 },
  gateMark: {
    width: 64,
    height: 64,
    borderRadius: mobileRadius.card,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 8,
  },
  content: {
    paddingHorizontal: mobileLayout.screenGutter,
    paddingTop: 8,
    // D2-10: the sticky footer now carries a status/reason line ABOVE its
    // Back + primary bar, so the shared clearance alone would let the last
    // card pass under it. Composed from tokens, never a fresh literal.
    paddingBottom: mobileLayout.bottomClearance + mobileLayout.sectionGap,
    gap: mobileLayout.sectionGap,
  },
  contentAccessibility: { paddingBottom: 28 },
  heading: { gap: 5 },
  eyebrow: { ...mobileTypography.overline },
  // Migrated off a local 28/900/-0.7 (§F): `display` is the canonical role
  // for the biggest headline on a screen, which this is.
  title: { ...mobileTypography.display },
  subtitle: { ...mobileTypography.meta },
  stepsScroll: { marginHorizontal: -mobileLayout.screenGutter },
  steps: { paddingHorizontal: mobileLayout.screenGutter, gap: 8 },
  // Outline chip → filled chip (Electric Blue sweep, rule 5): the resting
  // and completed fills now carry their own contrast, so the hairline that
  // used to do that work is gone. Colour is applied at the call site.
  step: {
    minWidth: 82,
    minHeight: 46,
    borderRadius: mobileRadius.control,
    paddingHorizontal: 11,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  stepIndex: {
    width: 22,
    height: 22,
    borderRadius: mobileRadius.control,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepNumber: { ...mobileTypography.microNumeric },
  // Migrated off a local 11/800 (§F): `micro` is the canonical role at this
  // size; the chip's selected state is already carried by its fill and the
  // numbered badge, not by this label's weight.
  stepLabel: { ...mobileTypography.micro, textTransform: 'capitalize' },
  section: { gap: 12 },
  // Composition rebuild follow-up: this used to share `overline` with the
  // screen-level `eyebrow` above (two uppercase eyebrows on one screen, spec
  // §4 allows one). These are section titles inside the body, not a second
  // eyebrow — `sectionTitle` (sentence case) is the role the spec names for
  // that, the same role `condition-diagram-screen.tsx` and
  // `stop-closeout-screen.tsx` already use for their own in-body headers.
  sectionLabel: { ...mobileTypography.sectionTitle },
  // Dead in the current screen tree (superseded by `SyncStatusBanner`, which
  // draws itself) — this shape (`sync`/`syncCopy`/`syncTitle`/`syncDetail`/
  // `syncButton`/`syncButtonText`) is kept only if a caller still resolves it;
  // none does as of the M-30 fold, but the keys stay migrated-in-place rather
  // than deleted, since this file is shared scope.
  sync: {
    minHeight: 70,
    borderRadius: mobileRadius.card,
    padding: 13,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11,
  },
  syncCopy: { flex: 1, minWidth: 0, gap: 2 },
  syncTitle: { ...mobileTypography.label },
  syncDetail: { ...mobileTypography.micro },
  syncButton: { minHeight: 44, borderRadius: mobileRadius.control, justifyContent: 'center', paddingHorizontal: 13 },
  syncButtonText: { ...mobileTypography.label },
  walkaround: { borderRadius: mobileRadius.card, padding: 16, gap: 13 },
  // Migrated off a local 20/800/-0.25 that shadowed the CANONICAL role of the
  // same name (`mobileTypography.cardTitle`, 16/600) with different numbers
  // (§F/S9) — `sectionTitle` (18/700/-0.25) keeps the same letter-spacing and
  // sits closest in size/weight to the header this card, the mark rows, and
  // the sign-step warning were actually using.
  cardTitle: { ...mobileTypography.sectionTitle },
  cardBody: { ...mobileTypography.meta },
  // The folded sync line under the progress bar (M-30) — quiet, on the
  // Midnight card, well under body size so it never competes with the card
  // title above it.
  syncFoldLine: { ...mobileTypography.micro },
  progressTrack: { height: 6, borderRadius: mobileRadius.pill, overflow: 'hidden' },
  progressFill: { height: '100%', borderRadius: mobileRadius.pill },
  angleGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  // Outline chip → filled chip: colour (selected / done / resting) is applied
  // at the call site; the hairline border is gone.
  angle: {
    width: '48%',
    flexGrow: 1,
    minHeight: 58,
    borderRadius: mobileRadius.control,
    paddingHorizontal: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  angleAccessibility: { width: '100%' },
  angleOrder: {
    width: 27,
    height: 27,
    borderRadius: mobileRadius.control,
    alignItems: 'center',
    justifyContent: 'center',
  },
  angleOrderText: { ...mobileTypography.microNumeric },
  angleText: { flex: 1, ...mobileTypography.label },
  // Card sitting on the canvas: fill contrast does the work now, no hairline.
  fieldCard: { borderRadius: mobileRadius.card, padding: 14, gap: 14 },
  fieldLabel: { ...mobileTypography.label },
  conditionRow: {
    minHeight: 52,
    borderRadius: mobileRadius.control,
    paddingHorizontal: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  conditionRowText: { flex: 1, ...mobileTypography.bodyStrong },
  input: {
    minHeight: 48,
    borderWidth: 1,
    borderRadius: mobileRadius.control,
    paddingHorizontal: 13,
    ...mobileTypography.body,
  },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { minHeight: 44, borderRadius: mobileRadius.control, paddingHorizontal: 12, justifyContent: 'center' },
  chipText: { ...mobileTypography.label },
  removeMark: { minHeight: 44, justifyContent: 'center' },
  removeMarkText: { ...mobileTypography.bodyStrong },
  damageSummary: { borderRadius: mobileRadius.card, padding: 15, gap: 5 },
  damageGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  damage: {
    width: '31%',
    flexGrow: 1,
    minHeight: 82,
    borderRadius: mobileRadius.control,
    padding: 12,
    justifyContent: 'space-between',
  },
  damageAccessibility: { width: '48%' },
  damageCode: { ...mobileTypography.title },
  damageLabel: { ...mobileTypography.micro },
  notes: { minHeight: 116, borderWidth: 1, borderRadius: mobileRadius.control, padding: 13, ...mobileTypography.body },
  // Still used by the SIGN step's "Evidence required" banner (untouched by
  // S4) — the review step no longer wraps its own summary in this card.
  reviewSummary: { borderRadius: mobileRadius.card, padding: 16, gap: 7 },
  // Card sitting on the canvas: fill contrast does the work now, no hairline.
  evidenceRow: {
    minHeight: 58,
    borderRadius: mobileRadius.control,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 13,
    gap: 11,
  },
  evidenceLabel: { flex: 1, ...mobileTypography.label },
  // Migrated off a local 10/800 (§F): `micro` is the canonical role nearest
  // this size.
  evidenceStatus: { ...mobileTypography.micro, textTransform: 'capitalize' },
  // S4: the condition diagram, composed unmodified and stacked panel-by-panel
  // — see `ConditionDiagramPanel`'s own header comment for why the touch
  // surface must never be nested under a transform. This wrapper only spaces
  // the panels; it owns none of their geometry.
  diagramGroup: { gap: 16 },
  // The one flat line that replaced the lavender "Evidence before signature"
  // card (S4). `flex-start` + a `marginTop` on the dot (below) keeps the dot
  // pinned to the first line's cap-height when the sentence wraps at
  // accessibility sizes, rather than drifting to the wrapped block's center.
  summaryLine: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  summaryDot: { width: 7, height: 7, borderRadius: mobileRadius.pill, marginTop: 6 },
  summaryText: { flex: 1, ...mobileTypography.meta },
  // S4: the photo grid's quiet tile — tighter gutters than the shared
  // `EvidenceGrid` (8 vs 10) per the density-rhythm pass, and the amber
  // "SAVED LOCALLY" caps are gone: see `evidenceTilePresentation` for which
  // states still earn a colored mark.
  photoGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  photoTile: {
    width: '48%',
    flexGrow: 1,
    overflow: 'hidden',
    borderRadius: mobileRadius.control,
  },
  photoTileAccessibility: { width: '100%' },
  photoThumb: { height: 96, alignItems: 'center', justifyContent: 'center' },
  photoMeta: { padding: 9, gap: 4 },
  photoLabel: { ...mobileTypography.label },
  photoStatusRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  photoStatusText: { ...mobileTypography.micro },
  consent: { ...mobileTypography.label },
  // Card sitting on the canvas: fill contrast does the work now, no hairline.
  storedSignature: {
    minHeight: 76,
    borderRadius: mobileRadius.card,
    flexDirection: 'row',
    alignItems: 'center',
    padding: 14,
    gap: 11,
  },
  storedText: { flex: 1, ...mobileTypography.label },
  // D2-10: ONE footer geometry — a status/reason line above a Back + primary
  // bar, on every step. The three the wizard used to draw (full-width single
  // button, Back + primary, status word + right-offset primary) are gone.
  footer: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 24,
    gap: 8,
  },
  footerBar: { flexDirection: 'row', gap: 10 },
  footerStatus: { flexDirection: 'row' },
  footerReason: { ...mobileTypography.meta },
  footerOverlay: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  footerEmbedded: { marginHorizontal: -18, marginTop: 4 },
  footerAccessibility: { paddingBottom: 18 },
  footerBarAccessibility: { flexDirection: 'column-reverse' },
  // The signed-state footer (M-31): the StatusIndicator sits beside the one
  // remaining action, never stacked as its own full-width row.
  signedRow: { justifyContent: 'center' },
  // Quiet secondary: filled (surfaceMuted + ink) at the call site, no border.
  secondary: {
    minHeight: 52,
    paddingHorizontal: 18,
    borderRadius: mobileRadius.control,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryAccessibility: { width: '100%' },
  secondaryText: { ...mobileTypography.label },
  primary: {
    flex: 1,
    minHeight: 52,
    borderRadius: mobileRadius.control,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 18,
  },
  primaryAccessibility: { flex: 0, width: '100%' },
  primaryText: { ...mobileTypography.bodyStrong },
  gateTitle: { ...mobileTypography.titleLarge, textAlign: 'center' },
  gateBody: { maxWidth: 320, ...mobileTypography.body, textAlign: 'center' },
});
