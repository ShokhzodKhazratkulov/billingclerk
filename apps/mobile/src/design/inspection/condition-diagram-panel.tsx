import { useState } from 'react';
import { Image } from 'expo-image';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { FrameViewValue } from '@billingclerk/shared/inspection-shared';
import type { FrameBodyType } from '@billingclerk/shared/vehicle-frames-paths';
import { FRAME_ART } from '@billingclerk/shared/vehicle-frames-paths';

import { mobileRadius, mobileTypography, useMobilePalette } from '@/design';
import { FRAME_ASSETS } from './frame-assets';
import {
  normalizeTap,
  outlineRect,
  type Rect,
} from '@/inspection/condition-sheet-contract';
import {
  markAtPoint,
  markerOffset,
  type ConditionPanel,
  type PlaceableMark,
} from '@/inspection/condition-diagram-contract';

export interface PanelMark extends PlaceableMark {
  /** The number the driver sees, matching the list below and the printed BOL. */
  index: number;
}

/**
 * One view of the vehicle: artwork, a tap catcher, and the marks placed on it.
 *
 * THE TOUCH SURFACE IS A SIBLING OF THE MIRROR, NEVER ITS ANCESTOR.
 *
 * The earlier shape — `Pressable` wrapping a mirrored `<View>` — looked safe and
 * was not. It shipped a measured defect: on the passenger panel a tap at visual
 * x≈0.633 stored `x: 0.36486`, the byte-exact mirror complement, so the dot drew
 * where the finger was not, the area label named the far end of the car, and
 * tapping the dot could not reopen it. Four independent Simulator observations,
 * one cause.
 *
 * The cause is not "React Native resolves touches in post-transform space" —
 * `locationX` is not relative to the responder at all. Read the shipped RN 0.86
 * source:
 *
 *   React/Fabric/RCTSurfaceTouchHandler.mm:82  componentView = uiTouch.view
 *     ...:83-92  walk UP to the first view answering `touchEventEmitterAtPoint:`
 *     ...:59     offsetPoint = [uiTouch locationInView:activeTouch.componentView]
 *   ReactCommon/.../BaseTouch.cpp:16           locationX = touch.offsetPoint.x
 *
 * Every `RCTViewComponentView` answers that selector (RCTViewComponentView.mm:
 * 1665), so the walk stops at the DEEPEST plain `<View>` under the finger, not at
 * the `Pressable` that handles the press. `locationInView:` converts through the
 * layer transform. Put the art inside the tap catcher and `locationX` arrives in
 * ART space — mirrored — while `markerOffset` and `bodyAreaLabel` speak DISPLAYED
 * space (brief §E.2: "displayed space preserved").
 *
 * So the art is a SIBLING of the `Pressable`, not a descendant, and it carries
 * `pointerEvents="none"` so it can never be a hit target whatever the z-order
 * becomes. No transformed node exists on the tap catcher's ancestor-or-self
 * chain, which is the property that makes `locationX` displayed space on BOTH
 * panels. `normalizeTap` is untouched (§E.2 pins it).
 *
 * The same rule is why every marker keeps `pointerEvents="none"`: without it a
 * 22pt dot becomes the hit view and `locationX` arrives relative to the DOT.
 *
 * None of this is observable from this package — vitest runs `node` with no
 * renderer. The source guard beside this file pins the shape; the Simulator
 * coordinate round trip is what proves the runtime.
 */
export function ConditionDiagramPanel({
  bodyType,
  disabled = false,
  marks,
  onAddUnplaced,
  onSelectMark,
  onTap,
  panel,
}: {
  bodyType: FrameBodyType;
  disabled?: boolean;
  marks: readonly PanelMark[];
  /**
   * The VoiceOver path. A coordinate tap is meaningless to a screen-reader
   * user, so the panel offers a named action that records the mark against this
   * panel with NO coordinate — all three of view/x/y absent, which is the one
   * shape the boundary and the server both accept beside a full trio. The panel
   * is still named on the BOL through the free-text area.
   */
  onAddUnplaced: () => void;
  /** An existing mark was tapped — open it rather than stacking a new one. */
  onSelectMark: (markId: string) => void;
  /** A fresh point on the vehicle, normalized 0..1 in outline space. */
  onTap: (view: FrameViewValue, point: { x: number; y: number }) => void;
  panel: ConditionPanel;
}) {
  const palette = useMobilePalette();
  const [size, setSize] = useState({ width: 0, height: 0 });
  const art = FRAME_ART[bodyType][panel.artView];
  // THIS panel's rect, from THIS panel's measured size and THIS panel's art.
  // Both the tap and every marker are resolved against this one value, which is
  // what keeps them in the same space.
  const rect: Rect = outlineRect(size, art);
  const placed = marks.filter(
    (mark) => mark.view === panel.view && mark.x !== null && mark.y !== null
  );

  return (
    <View style={styles.wrapper}>
      {/* D2-9: `sectionTitle`, sentence case. As an `overline` this printed
          DRIVER SIDE / PASSENGER SIDE / FRONT — three uppercase eyebrows on one
          screen, where the spec allows one (COMPOSITION_SPEC §4). The label is
          authored sentence-case already ("Driver side", `FRAME_VIEWS`); only
          the role was shouting it. */}
      <Text
        maxFontSizeMultiplier={1.7}
        style={[styles.title, { color: palette.ink }]}>
        {panel.label}
      </Text>
      <View
        style={[
          styles.panel,
          {
            // The decisive rule: the container takes the ART's ratio, so
            // outlineRect returns the full container and the letterbox margin
            // is zero by construction. Tap space IS marker space.
            aspectRatio: panel.ratio,
            // D2-8: the vehicle outline is the lowest-contrast object in a
            // LEGAL flow — a mid-grey line drawing on a grey `surfaceMuted`
            // panel. The frame is `surface` now and the artwork is tinted
            // `ink`, which is the contrast a diagram a signature is taken over
            // has to carry.
            backgroundColor: palette.surface,
            borderColor: palette.line,
          },
        ]}>
        {/* Transform starts. This subtree is NOT an ancestor of the tap
            catcher, and pointerEvents="none" keeps it from ever being the hit
            view whose coordinate space `locationX` is reported in. */}
        <View
          pointerEvents="none"
          style={[styles.art, panel.mirrored && styles.mirrored]}>
          <Image
            contentFit="contain"
            source={FRAME_ASSETS[bodyType][panel.artView]}
            style={styles.image}
            // One tint for one PNG: the asset carries body silhouette and
            // interior detail (wheel spokes, exhaust) at the SAME stroke
            // weight, so a two-weight rendering needs re-authored artwork, not
            // a prop. Recorded as a follow-up in the D2 report; contrast is the
            // half that is fixable here and it is the half that was failing.
            tintColor={palette.ink}
          />
        </View>
        {/* Transform ENDS. Everything below is in displayed space. */}
        <Pressable
          accessibilityActions={[
            { name: 'addMark', label: `Add mark to ${panel.label}` },
          ]}
          accessibilityHint="Places a condition marker where you tap"
          accessibilityLabel={`${panel.label}, tap to place a condition marker`}
          accessibilityRole="button"
          disabled={disabled}
          onAccessibilityAction={(event) => {
            if (event.nativeEvent.actionName === 'addMark') onAddUnplaced();
          }}
          onPress={(event) => {
            // THIS panel's own size and THIS panel's own view. Sharing one size
            // across panels is the silent killer: a sedan side is 2.91:1 and its
            // front 1.35:1, and the wrong pairing still returns a value inside
            // 0..1 — it does not return null, it records a different panel of the
            // car.
            //
            // `locationX` is displayed space ONLY because this Pressable is the
            // deepest hit-testable view here: the art is a pointer-transparent
            // sibling and every marker is pointerEvents="none". Nest anything
            // touchable under it and the coordinate silently changes frame.
            const point = {
              x: event.nativeEvent.locationX,
              y: event.nativeEvent.locationY,
            };
            const hit = markAtPoint(placed, panel.view, rect, point);
            if (hit) {
              onSelectMark(hit);
              return;
            }
            const next = normalizeTap(point, size, bodyType, panel.view);
            // A tap on the letterbox is not a point on the car. Snapping it to
            // an edge would record a panel the driver never touched.
            if (next) onTap(panel.view, next);
          }}
          onLayout={(event) => setSize(event.nativeEvent.layout)}
          style={styles.touch}>
          {placed.map((mark) => {
            // The SAME rect the tap was normalized against — never a percentage
            // of the outer box, which is the arithmetic that drifted before.
            const offset = markerOffset(rect, mark.x as number, mark.y as number);
            return (
              <View
                key={mark.id}
                pointerEvents="none"
                style={[
                  styles.marker,
                  {
                    // Never palette.danger: naming a condition is an observation,
                    // and Haulspan does not assign liability.
                    backgroundColor: palette.infoSoft,
                    borderColor: palette.info,
                    left: offset.left,
                    top: offset.top,
                  },
                ]}>
                <Text
                  allowFontScaling={false}
                  style={[styles.markerText, { color: palette.infoInk }]}>
                  {mark.index}
                </Text>
              </View>
            );
          })}
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: { gap: 6 },
  title: { ...mobileTypography.sectionTitle },
  panel: {
    width: '100%',
    borderWidth: 1,
    borderRadius: mobileRadius.control,
    borderCurve: 'continuous',
    overflow: 'hidden',
  },
  art: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
  image: { width: '100%', height: '100%' },
  mirrored: { transform: [{ scaleX: -1 }] },
  // The tap catcher, laid over the art at exactly the panel's frame. It is a
  // SIBLING of `art`, so no transform sits between it and the panel box, and it
  // is last in the tree so it wins the hit test regardless.
  touch: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
  marker: {
    position: 'absolute',
    width: 22,
    height: 22,
    marginLeft: -11,
    marginTop: -11,
    borderRadius: mobileRadius.pill,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // Migrated to the canonical scale (§F): `microNumeric` is the exact-size
  // tabular role for a small numbered badge.
  markerText: { ...mobileTypography.microNumeric },
});
