import type { RefObject } from 'react';
import { ScrollView, View } from 'react-native';
import {
  PHOTO_ANGLES,
  PHOTO_ANGLE_LABELS,
  type PhotoAngle,
} from '@billingclerk/shared/inspection-shared';
import type { FrameBodyType } from '@billingclerk/shared/vehicle-frames-paths';

import { FieldPressable, triggerFieldHaptic, useMobilePalette } from '@/design';
import { InspectionCameraGuide } from '@/design/inspection/inspection-camera-guide';

import { guidedCameraStyles as styles } from './guided-inspection-camera-screen.styles';

/** The required-angle rail, extracted from the camera screen unchanged to keep
 *  that file under the 600-LOC ratchet beside the condition surface. */
export function GuidedCameraRail({
  bodyType,
  captured,
  currentAngle,
  onSelect,
  railRef,
}: {
  bodyType: FrameBodyType;
  captured: readonly PhotoAngle[];
  currentAngle: PhotoAngle;
  onSelect: (angle: PhotoAngle) => void;
  railRef: RefObject<ScrollView | null>;
}) {
  const palette = useMobilePalette();
  const capturedSet = new Set(captured);
  return (
    <ScrollView
      alwaysBounceVertical={false}
      contentContainerStyle={styles.railContent}
      ref={railRef}
      showsVerticalScrollIndicator={false}
      style={[styles.rail, { backgroundColor: palette.instrumentMuted }]}>
      {PHOTO_ANGLES.map((angle) => {
        const selected = currentAngle === angle;
        const done = capturedSet.has(angle);
        return (
          <FieldPressable
            accessibilityLabel={`${PHOTO_ANGLE_LABELS[angle]}${
              done ? ', captured' : ', required'
            }`}
            accessibilityRole="button"
            accessibilityState={{ selected }}
            key={angle}
            onPress={() => {
              onSelect(angle);
              void triggerFieldHaptic('selection');
            }}
            restColor={selected ? palette.surfaceElevated : 'transparent'}
            style={styles.railItem}>
            <View style={styles.railGuide}>
              <InspectionCameraGuide
                angle={angle}
                bodyType={bodyType}
                color={selected ? palette.muted : palette.inputLine}
                compact
              />
            </View>
            {done ? (
              <View style={[styles.railState, { backgroundColor: palette.success }]} />
            ) : null}
          </FieldPressable>
        );
      })}
    </ScrollView>
  );
}
