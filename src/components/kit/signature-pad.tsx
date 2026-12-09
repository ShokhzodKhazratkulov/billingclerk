"use client";

/**
 * Hand-rolled signature pad (eBOL v1) — pointer-events canvas, no deps.
 *
 * DPR-scaled backing store so strokes stay crisp on retina phones; strokes are
 * kept in CSS-pixel space and replayed on resize (rotating the phone must not
 * eat a half-drawn signature). Smoothing = quadratic curves through segment
 * midpoints (the standard "draw to the midpoint, curve through the point"
 * technique). Ink is always near-black on a white pad — the exported PNG lands
 * on a printed white BOL, so it must not follow the app theme.
 *
 * Parent contract: `onEmptyChange` drives submit-button enablement (React
 * state, re-renders); the imperative handle snapshots the pad at submit time.
 * getBlob resolves null while empty.
 */
import * as React from "react";

export interface SignaturePadHandle {
  /** PNG of the current drawing at backing-store resolution; null if empty. */
  getBlob: () => Promise<Blob | null>;
}

type Point = { x: number; y: number };
const INK = "#111827";
const PAD_HEIGHT = 160;

function mid(a: Point, b: Point): Point {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

/** Replay one stroke as midpoint-smoothed quadratics (or a dot for a tap). */
function drawStroke(ctx: CanvasRenderingContext2D, pts: Point[]) {
  if (pts.length === 0) return;
  ctx.beginPath();
  if (pts.length < 3) {
    const p = pts[0];
    ctx.arc(p.x, p.y, 1.2, 0, Math.PI * 2);
    ctx.fillStyle = INK;
    ctx.fill();
    return;
  }
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length - 1; i++) {
    const m = mid(pts[i], pts[i + 1]);
    ctx.quadraticCurveTo(pts[i].x, pts[i].y, m.x, m.y);
  }
  ctx.stroke();
}

export const SignaturePad = React.forwardRef<
  SignaturePadHandle,
  {
    disabled?: boolean;
    label?: string;
    onEmptyChange?: (empty: boolean) => void;
    typedSignature?: string;
  }
>(function SignaturePad(
  {
    disabled = false,
    label = "Sign here",
    onEmptyChange,
    typedSignature = "",
  },
  ref
) {
  const canvasRef = React.useRef<HTMLCanvasElement | null>(null);
  const strokesRef = React.useRef<Point[][]>([]);
  const typedSignatureRef = React.useRef<string | null>(null);
  const drawingRef = React.useRef(false);
  const [empty, setEmpty] = React.useState(true);
  const typedInputId = React.useId();
  const typedHelpId = React.useId();

  const setIsEmpty = (v: boolean) => {
    setEmpty(v);
    onEmptyChange?.(v);
  };

  const configureCtx = (ctx: CanvasRenderingContext2D) => {
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
  };

  const redraw = React.useCallback(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    configureCtx(ctx);
    for (const stroke of strokesRef.current) drawStroke(ctx, stroke);
    if (typedSignatureRef.current) {
      const rect = canvas.getBoundingClientRect();
      ctx.save();
      ctx.fillStyle = INK;
      ctx.font = 'italic 28px "Segoe Script", "Bradley Hand", cursive';
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(
        typedSignatureRef.current,
        rect.width / 2,
        rect.height / 2,
        Math.max(1, rect.width - 32)
      );
      ctx.restore();
    }
  }, []);

  // A committed typed signature represents the exact name that was applied.
  // If the parent name changes afterwards, invalidate only that typed
  // signature; a hand-drawn signature is independent and remains intact.
  React.useEffect(() => {
    const committedTypedSignature = typedSignatureRef.current;
    if (
      committedTypedSignature === null ||
      committedTypedSignature === typedSignature.trim()
    ) {
      return;
    }
    typedSignatureRef.current = null;
    strokesRef.current = [];
    redraw();
    setEmpty(true);
    onEmptyChange?.(true);
  }, [onEmptyChange, redraw, typedSignature]);

  // DPR-scaled backing store, re-sized (and strokes replayed) on layout change.
  React.useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const resize = () => {
      const dpr = window.devicePixelRatio || 1;
      const rect = canvas.getBoundingClientRect();
      canvas.width = Math.max(1, Math.round(rect.width * dpr));
      canvas.height = Math.max(1, Math.round(rect.height * dpr));
      redraw();
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    return () => ro.disconnect();
  }, [redraw]);

  const pointFromEvent = (e: React.PointerEvent<HTMLCanvasElement>): Point => {
    const rect = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (disabled) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    if (typedSignatureRef.current) {
      typedSignatureRef.current = null;
      strokesRef.current = [];
    }
    drawingRef.current = true;
    strokesRef.current.push([pointFromEvent(e)]);
    if (empty) setIsEmpty(false);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (disabled || !drawingRef.current) return;
    const stroke = strokesRef.current[strokesRef.current.length - 1];
    stroke.push(pointFromEvent(e));
    // Incremental segment: curve from the previous midpoint through the
    // previous point to the new midpoint — matches the full-replay geometry.
    const n = stroke.length;
    if (n < 3) return;
    const ctx = canvasRef.current?.getContext("2d");
    if (!ctx) return;
    configureCtx(ctx);
    const m0 = mid(stroke[n - 3], stroke[n - 2]);
    const m1 = mid(stroke[n - 2], stroke[n - 1]);
    ctx.beginPath();
    ctx.moveTo(m0.x, m0.y);
    ctx.quadraticCurveTo(stroke[n - 2].x, stroke[n - 2].y, m1.x, m1.y);
    ctx.stroke();
  };

  const endStroke = () => {
    if (!drawingRef.current) return;
    drawingRef.current = false;
    // Taps produce a dot only on replay — draw it now so the ink is immediate.
    redraw();
  };

  React.useImperativeHandle(ref, () => ({
    getBlob() {
      const canvas = canvasRef.current;
      // The typed rendering is valid only for the exact authoritative signer
      // name supplied by the parent. This closes the brief pre-effect window
      // after that name changes.
      if (
        typedSignatureRef.current &&
        typedSignatureRef.current !== typedSignature.trim()
      ) {
        return Promise.resolve(null);
      }
      if (
        !canvas ||
        (strokesRef.current.length === 0 && !typedSignatureRef.current)
      ) {
        return Promise.resolve(null);
      }
      return new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    },
  }));

  return (
    <div className="w-full space-y-2">
      <div className="relative w-full" style={{ height: PAD_HEIGHT }}>
        <canvas
          ref={canvasRef}
          role="img"
          aria-label={
            disabled
              ? `${label}. Signing in progress.`
              : `${label}. Draw with a pointer, or use the typed signature alternative below.`
          }
          className="h-full w-full touch-none rounded-md border border-input bg-white"
          style={{ touchAction: "none" }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endStroke}
          onPointerCancel={endStroke}
        />
        {empty && (
          <span className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-gray-600 select-none">
            {label}
          </span>
        )}
        {!empty && (
          <button
            type="button"
            disabled={disabled}
            onClick={() => {
              strokesRef.current = [];
              typedSignatureRef.current = null;
              redraw();
              setIsEmpty(true);
            }}
            className="absolute top-0 right-0 flex size-[var(--tma-touch-target-min,2.75rem)] items-center justify-center rounded-md border border-input bg-white text-xs font-medium text-gray-600 outline-none hover:text-gray-900 focus-visible:border-gray-900 focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-gray-900"
          >
            Clear
          </button>
        )}
      </div>

      <details className="rounded-md border border-input">
        <summary className="flex min-h-[var(--tma-touch-target-min,2.75rem)] cursor-pointer items-center px-3 text-sm font-medium text-foreground">
          Use typed signature instead
        </summary>
        <div className="space-y-2 border-t border-input p-3">
          <label
            htmlFor={typedInputId}
            className="block text-xs font-medium text-muted-foreground"
          >
            Typed signature
          </label>
          <input
            id={typedInputId}
            type="text"
            value={typedSignature}
            readOnly
            disabled={disabled}
            aria-describedby={typedHelpId}
            autoComplete="name"
            maxLength={120}
            className="min-h-[var(--tma-touch-target-min,2.75rem)] w-full rounded-md border border-input bg-transparent px-3 text-base text-foreground outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring"
          />
          <p id={typedHelpId} className="text-xs text-muted-foreground">
            This value comes from the signer name and cannot be edited here.
          </p>
          <button
            type="button"
            disabled={disabled || !typedSignature.trim()}
            onClick={() => {
              const value = typedSignature.trim();
              if (!value) return;
              strokesRef.current = [];
              typedSignatureRef.current = value;
              redraw();
              setIsEmpty(false);
            }}
            className="min-h-[var(--tma-touch-target-min,2.75rem)] w-full rounded-md border border-input bg-background px-3 text-sm font-medium text-foreground outline-none hover:bg-muted focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
          >
            Apply typed signature
          </button>
        </div>
      </details>
    </div>
  );
});
