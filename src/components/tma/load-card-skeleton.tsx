"use client";

/**
 * Skeletons shaped like the content they replace.
 *
 * A generic grey block tells a driver nothing and makes the real content jump
 * when it lands. These mirror the LoadCard's actual line rhythm — chip, title,
 * vehicle, route, money — so the layout settles instead of reflowing.
 * ZERO SERVER IMPORTS (C-8).
 */
import * as React from "react";

/** One shimmer bar. Width is a percentage so it scales with the viewport. */
function Bar({ w, h = "h-3" }: { w: string; h?: string }) {
  return (
    <div
      className={`${h} tma-skeleton-bar rounded`}
      style={{ width: w }}
    />
  );
}

export function LoadCardSkeleton({ delayMs = 0 }: { delayMs?: number }) {
  return (
    <div
      className="tma-list-card tma-animate-in space-y-2"
      style={{ animationDelay: `${delayMs}ms` }}
      aria-hidden="true"
    >
      <Bar w="28%" h="h-5" />
      <Bar w="45%" h="h-4" />
      <Bar w="62%" />
      <Bar w="70%" />
      <div className="flex items-center gap-3 pt-0.5">
        <Bar w="22%" h="h-4" />
        <Bar w="26%" />
      </div>
    </div>
  );
}

/** Agenda skeleton: a section heading plus cards, matching TodayScreen. */
export function TodaySkeleton() {
  return (
    <div className="space-y-4 p-4" role="status" aria-label="Loading your day">
      <Bar w="18%" />
      <LoadCardSkeleton />
      <LoadCardSkeleton delayMs={60} />
      <Bar w="24%" />
      <LoadCardSkeleton delayMs={120} />
    </div>
  );
}

/** Pipeline skeleton: segmented control plus cards. */
export function PipelineSkeleton() {
  return (
    <div className="space-y-3 p-4" role="status" aria-label="Loading your loads">
      <div className="h-11 tma-skeleton-bar rounded-lg" />
      <LoadCardSkeleton />
      <LoadCardSkeleton delayMs={60} />
      <LoadCardSkeleton delayMs={120} />
    </div>
  );
}

/** Statement skeleton: header block plus grouped rows. */
export function StatementSkeleton() {
  return (
    <div className="space-y-3 p-4" role="status" aria-label="Loading your statement">
      <div className="tma-surface tma-panel space-y-2" aria-hidden="true">
        <Bar w="30%" />
        <Bar w="55%" h="h-5" />
        <Bar w="40%" />
      </div>
      <div className="tma-surface tma-panel space-y-3" aria-hidden="true">
        {[68, 74, 61, 80].map((width, index) => (
          <div key={index} className="flex items-center justify-between gap-4">
            <Bar w={`${width / 2}%`} />
            <Bar w="20%" />
          </div>
        ))}
      </div>
    </div>
  );
}
