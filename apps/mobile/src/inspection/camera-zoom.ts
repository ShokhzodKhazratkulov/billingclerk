export const INSPECTION_ZOOM_STEPS = [
  0,
  0.056,
  0.112,
  0.168,
  0.224,
  0.28,
] as const;

export const INSPECTION_ZOOM_MIN = INSPECTION_ZOOM_STEPS[0];
export const INSPECTION_ZOOM_MAX =
  INSPECTION_ZOOM_STEPS[INSPECTION_ZOOM_STEPS.length - 1];

/**
 * Level index for the ultra-wide (0.5×) lens step, one stop BELOW the main
 * lens's widest view. expo-camera pins the zoom floor at the selected lens's
 * 1.0 videoZoomFactor, so a wider view than `zoom: 0` requires switching the
 * physical lens via `selectedLens` — a discrete step, not a zoom value.
 */
export const ULTRA_WIDE_LEVEL = -1;

/**
 * Width of the virtual pinch zone below the main lens's zoom floor. A pinch
 * that drives the continuous value into [-ULTRA_WIDE_PINCH_ZONE, 0) commits
 * to the ultra-wide step on release; the camera preview itself never receives
 * a negative zoom (the animated prop clamps at 0).
 */
export const ULTRA_WIDE_PINCH_ZONE = INSPECTION_ZOOM_STEPS[1];

/**
 * Every localization of AVFoundation's "Back Ultra Wide Camera" device name,
 * extracted from the iOS 26.5 runtime's AVCaptureDeviceNames.strings tables
 * (53 locales, 45 distinct non-English values). expo-camera exposes lenses to
 * JS ONLY as `localizedName`, which follows the phone's SYSTEM LANGUAGE — an
 * English-only regex silently loses the 0.5× step on every non-English phone
 * (a Russian phone reports «Задняя сверхширокоугольная камера»; an Uzbek
 * phone falls back to the Russian table). Exact-match against this catalog,
 * verified collision-free against every other lens name in every locale.
 * Drift risk: Apple rewording a translation degrades to the main-lens floor
 * — the pre-feature behavior — never to a wrong lens.
 */
const BACK_ULTRA_WIDE_LOCALIZED_NAMES = new Set([
  'Back Ultra Wide Camera',
  'Camera cực rộng mặt sau',
  'Cameră cu obiectiv ultra‑superangular spate',
  'Caméra très grand angle arrière',
  'Caméra ultra grand angle arrière',
  'Càmera posterior amb ultra gran angular',
  'Cámara trasera con ultra gran angular',
  'Cámara ultra gran angular posterior',
  'Câmara ultra grande angular traseira',
  'Câmera Ultra-Angular Traseira',
  'Fotocamera con ultra-grandangolo (posteriore)',
  'Galinė itin plataus objektyvo vaizdo kamera',
  'Hátsó, ultraszéles látószögű kamera',
  'Kamera Ultra Lebar Belakang',
  'Kamera Ultralebar Belakang',
  'Rückseitige Ultra-Weitwinkelkamera',
  'Stražnja ultra široka kamera',
  'Tylny aparat ultraszerokokątny',
  'Ultra Geniş Kamera Arka Yüzü',
  'Ultragroothoekcamera aan achterzijde',
  'Ultralaajakulmainen takakamera',
  'Ultravidvinkelkamera bak',
  'Ultravidvinkelkamera på baksidan',
  'Ultravidvinkelkameraet på bagsiden',
  'Zadnja ultraširokokotna kamera',
  'Zadná ultraširokouhlá kamera',
  'Zadní ultra širokoúhlý fotoaparát',
  'Πίσω υπερευρεία κάμερα',
  'Артқы ультра кең бұрышты камера',
  'Задна свръхширокоъгълна камера',
  'Задня надширококутна камера',
  'Задняя сверхширокоугольная камера',
  'מצלמה אולטרה-רחבה אחורית',
  'كاميرا خلفية عريضة جدًا',
  'پیچھے کا الٹرا وائیڈ کیمرا',
  'बैक अल्ट्रा वाइड कैमरा',
  'পিছনের আলট্রা ওয়াইড ক্যামেরা',
  'ବ୍ୟାକ୍ ଅଲ୍‌ଟ୍ରା ୱାଇଡ୍ କ୍ୟାମେରା',
  'బ్యాక్ అల్ట్రా వైడ్ కెమెరా',
  'ಹಿಂಬದಿ ಅಲ್ಟ್ರಾ ವೈಡ್ ಕ್ಯಾಮರಾ',
  'กล้องด้านหลังอัลตร้าไวด์',
  '后置超广角相机',
  '後置超廣角鏡頭相機',
  '背面超広角カメラ',
  '후면 울트라 와이드 카메라',
]);

/**
 * Find the back ultra-wide lens in an expo-camera `getAvailableLensesAsync`/
 * `onAvailableLensesChanged` list. Exact-match against the localized catalog
 * first (the phone's system language decides which string arrives), then an
 * English regex as a forward-compat fallback for renamed future variants.
 * Deliberately does NOT substring-match "Wide" alone: the virtual "Dual
 * Wide"/"Triple" devices contain it, and selecting one changes the
 * zoom-factor mapping under every existing step.
 */
export function findUltraWideLens(
  lenses: readonly string[]
): string | null {
  return (
    lenses.find((lens) => BACK_ULTRA_WIDE_LOCALIZED_NAMES.has(lens)) ??
    lenses.find((lens) => /ultra[\s-]?wide/i.test(lens)) ??
    null
  );
}

export function clampInspectionZoom(value: number): number {
  if (!Number.isFinite(value)) return INSPECTION_ZOOM_MIN;
  return Math.min(
    INSPECTION_ZOOM_MAX,
    Math.max(INSPECTION_ZOOM_MIN, value)
  );
}

export function inspectionZoomLevel(value: number): number {
  const clamped = clampInspectionZoom(value);
  let closestIndex = 0;
  let closestDistance = Number.POSITIVE_INFINITY;

  INSPECTION_ZOOM_STEPS.forEach((step, index) => {
    const distance = Math.abs(step - clamped);
    if (distance < closestDistance) {
      closestIndex = index;
      closestDistance = distance;
    }
  });

  return closestIndex;
}

export function stepInspectionZoom(
  value: number,
  direction: 'in' | 'out'
): number {
  const level = inspectionZoomLevel(value);
  return INSPECTION_ZOOM_STEPS[stepInspectionZoomLevel(level, direction)];
}

/**
 * Snap a continuous pinch value onto the step grid, returning the level AND
 * the exact step value together.
 *
 * The committed `zoomLevel` state and the animated camera zoom must never
 * disagree: the zoom-out button is disabled off `zoomLevel === 0`, so a pinch
 * that commits only the level while the camera keeps a continuous value can
 * leave the preview visibly zoomed with the button dead. Every pinch commit
 * must apply BOTH halves of this pair.
 */
export function snapInspectionZoom(
  value: number,
  minLevel: number = 0
): {
  level: number;
  zoom: number;
} {
  if (
    minLevel <= ULTRA_WIDE_LEVEL &&
    Number.isFinite(value) &&
    value < -ULTRA_WIDE_PINCH_ZONE / 2
  ) {
    return { level: ULTRA_WIDE_LEVEL, zoom: 0 };
  }
  const level = inspectionZoomLevel(value);
  return { level, zoom: INSPECTION_ZOOM_STEPS[level] };
}

/**
 * Step a zoom LEVEL INDEX rather than a zoom value.
 *
 * Callers that animate the zoom (`withTiming`) must not derive the next step
 * from the animated value: a tap that lands mid-animation reads an
 * intermediate number, `inspectionZoomLevel` snaps it to whichever step is
 * nearest, and the step is computed from the wrong base. Stepping the settled
 * level index instead makes repeated taps deterministic in both directions.
 */
export function stepInspectionZoomLevel(
  level: number,
  direction: 'in' | 'out',
  minLevel: number = 0
): number {
  const floor = minLevel <= ULTRA_WIDE_LEVEL ? ULTRA_WIDE_LEVEL : 0;
  const safeLevel = Number.isFinite(level)
    ? Math.min(
        INSPECTION_ZOOM_STEPS.length - 1,
        Math.max(floor, Math.trunc(level))
      )
    : 0;
  return direction === 'in'
    ? Math.min(INSPECTION_ZOOM_STEPS.length - 1, safeLevel + 1)
    : Math.max(floor, safeLevel - 1);
}

/**
 * The shared-value number a committed LEVEL pins the pinch base to. The
 * ultra-wide step keeps a NEGATIVE base so the next pinch starts inside the
 * virtual zone and pinching out crosses back into the main-lens grid; the
 * camera itself never sees it (the animated zoom prop clamps at 0).
 */
export function pinchBaseForLevel(level: number): number {
  return level <= ULTRA_WIDE_LEVEL
    ? -ULTRA_WIDE_PINCH_ZONE
    : INSPECTION_ZOOM_STEPS[
        Math.min(INSPECTION_ZOOM_STEPS.length - 1, Math.max(0, level))
      ];
}
