import Image from "next/image";

const MARK_ASPECT_RATIO = 334 / 48;

interface HaulspanMarkProps {
  className?: string;
  inverse?: boolean;
  priority?: boolean;
  /** Rendered height in CSS pixels; width follows the approved 334:48 artwork. */
  height: number;
  /** Use only when no adjacent text already names the product. */
  accessibleLabel?: string;
}

/** Approved Kinetic Capacity mark; the image geometry is owned by /public/brand. */
export function HaulspanMark({
  className,
  inverse = false,
  priority = false,
  height,
  accessibleLabel,
}: HaulspanMarkProps) {
  const width = Math.round(height * MARK_ASPECT_RATIO);

  return (
    <Image
      src={inverse ? "/brand/haulspan-mark-inverse.svg" : "/brand/haulspan-mark.svg"}
      alt={accessibleLabel ?? ""}
      aria-hidden={accessibleLabel ? undefined : "true"}
      width={width}
      height={height}
      priority={priority}
      className={className}
    />
  );
}
