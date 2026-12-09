import { Image } from 'expo-image';
import { View, type StyleProp, type ViewStyle } from 'react-native';

/**
 * The approved Haulspan brand mark: a compact, abstract strip of four load
 * slots moving through the Electric Blue ramp.
 *
 * The artwork is the OWNED asset at `assets/brand/haulspan-mark.png`, rendered
 * at its native aspect ratio so its approved geometry is preserved exactly.
 * Do not redraw it with shapes, glyphs, or the `HS` monogram.
 *
 * This is BRAND artwork with a FIXED four-slot count. It must never be used to
 * visualise trailer capacity — capacity is data-driven from
 * `nominalVehicleCapacity` and has its own accessible states.
 *
 * The mark is decorative whenever live `Haulspan` text sits beside it, so it
 * is hidden from assistive technology unless a label is supplied.
 */
const MARK_ASPECT_RATIO = 334 / 48;

export function HaulspanMark({
  height = 28,
  accessibilityLabel,
  style,
}: {
  /** Rendered height in points; width follows the approved aspect ratio. */
  height?: number;
  /** Supply only when no adjacent live text already names the product. */
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const decorative = !accessibilityLabel;

  return (
    <View
      accessible={decorative ? undefined : true}
      accessibilityRole={decorative ? undefined : 'image'}
      accessibilityLabel={accessibilityLabel}
      accessibilityElementsHidden={decorative ? true : undefined}
      importantForAccessibility={decorative ? 'no-hide-descendants' : undefined}
      style={style}>
      <Image
        source={require('../../../assets/brand/haulspan-mark.png')}
        contentFit="contain"
        style={{ height, width: height * MARK_ASPECT_RATIO }}
      />
    </View>
  );
}
