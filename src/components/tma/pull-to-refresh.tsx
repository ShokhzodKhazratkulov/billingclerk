"use client";

/**
 * Pull-to-refresh wrapper for the list screens.
 *
 * Gesture math lives in core/pull-to-refresh.ts; this only binds touch events
 * and renders the indicator. Uses passive listeners and never calls
 * preventDefault, so a normal scroll is untouched — the gesture arms only at
 * scrollTop 0 and gives up the moment the finger moves upward.
 * ZERO SERVER IMPORTS (C-8).
 */
import * as React from "react";
import { ArrowClockwise } from "@phosphor-icons/react";
import {
  initialPullState,
  pullEnd,
  pullMove,
  pullProgress,
  pullStart,
  shouldRefresh,
  type PullState,
} from "@/lib/tma/core/pull-to-refresh";
import { useTmaPlatform } from "@/lib/tma/platform/provider";

export function PullToRefresh({
  onRefresh,
  refreshing,
  children,
}: {
  onRefresh: () => void;
  refreshing: boolean;
  children: React.ReactNode;
}) {
  const platform = useTmaPlatform();
  const [pull, setPull] = React.useState<PullState>(initialPullState);
  const containerRef = React.useRef<HTMLDivElement | null>(null);
  // Held in a ref so the touchend handler reads the latest value without the
  // listener being re-bound on every move. Written in an effect, not during
  // render: a render-time ref write is not safe under the React Compiler.
  const pullRef = React.useRef(pull);
  React.useEffect(() => {
    pullRef.current = pull;
  }, [pull]);

  const onTouchStart = React.useCallback((event: React.TouchEvent) => {
    const scrollTop = containerRef.current?.scrollTop ?? window.scrollY;
    setPull((state) => pullStart(state, event.touches[0].clientY, scrollTop));
  }, []);

  const onTouchMove = React.useCallback((event: React.TouchEvent) => {
    setPull((state) => pullMove(state, event.touches[0].clientY));
  }, []);

  const onTouchEnd = React.useCallback(() => {
    if (shouldRefresh(pullRef.current)) {
      // Impact, not selection: the driver committed to an action with a result.
      platform.haptics.impact("light");
      onRefresh();
    }
    setPull(pullEnd());
  }, [onRefresh, platform]);

  const progress = pullProgress(pull);
  const showIndicator = pull.active || refreshing;

  return (
    <div
      ref={containerRef}
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
      onTouchEnd={onTouchEnd}
      onTouchCancel={() => setPull(pullEnd())}
    >
      <div
        className="flex items-center justify-center overflow-hidden"
        style={{
          height: refreshing ? 40 : pull.distance,
          // No transition while the finger is down — the indicator must track
          // the gesture exactly; easing it would feel laggy.
          transition: pull.active ? undefined : "height var(--tma-motion-fast, 140ms)",
        }}
        aria-hidden={!showIndicator}
      >
        {showIndicator && (
          <ArrowClockwise
            className={`size-5 text-[var(--tma-hint,#707579)] ${
              refreshing ? "tma-spin" : ""
            }`}
            weight="bold"
            style={{
              opacity: refreshing ? 1 : progress,
              transform: refreshing ? undefined : `rotate(${progress * 270}deg)`,
            }}
          />
        )}
      </div>
      {children}
    </div>
  );
}
