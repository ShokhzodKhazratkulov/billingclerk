import { describe, expect, it } from "vitest";
import {
  initialPullState,
  PULL_MAX_PX,
  PULL_RESISTANCE,
  PULL_THRESHOLD_PX,
  pullEnd,
  pullMove,
  pullProgress,
  pullStart,
  shouldRefresh,
} from "@/lib/tma/core/pull-to-refresh";

describe("arming", () => {
  it("arms only at the top of the list", () => {
    const armed = pullStart(initialPullState(), 100, 0);
    expect(armed.startY).toBe(100);
  });

  it("refuses to arm mid-scroll", () => {
    // Otherwise a pull hijacks a scroll the driver meant to continue.
    const state = pullStart(initialPullState(), 100, 240);
    expect(state.startY).toBeNull();
  });

  it("disarms an in-flight gesture once the list has scrolled", () => {
    const armed = pullStart(initialPullState(), 100, 0);
    expect(pullStart(armed, 120, 30).startY).toBeNull();
  });
});

describe("tracking", () => {
  it("damps finger travel so the pull feels attached", () => {
    const armed = pullStart(initialPullState(), 100, 0);
    const moved = pullMove(armed, 140);
    expect(moved.distance).toBe(40 * PULL_RESISTANCE);
    expect(moved.active).toBe(true);
  });

  it("caps the travel", () => {
    const armed = pullStart(initialPullState(), 0, 0);
    expect(pullMove(armed, 10_000).distance).toBe(PULL_MAX_PX);
  });

  it("treats upward movement as not-a-pull rather than a negative distance", () => {
    const armed = pullStart(initialPullState(), 200, 0);
    const moved = pullMove(armed, 150);
    expect(moved.distance).toBe(0);
    expect(moved.active).toBe(false);
  });

  it("ignores movement when never armed", () => {
    const state = initialPullState();
    expect(pullMove(state, 500)).toBe(state);
  });
});

describe("release", () => {
  it("refreshes only past the threshold", () => {
    const armed = pullStart(initialPullState(), 0, 0);
    const short = pullMove(armed, PULL_THRESHOLD_PX);
    expect(shouldRefresh(short)).toBe(false);

    const long = pullMove(armed, PULL_THRESHOLD_PX * 2 + 2);
    expect(shouldRefresh(long)).toBe(true);
  });

  it("lets a driver change their mind by pulling back", () => {
    const armed = pullStart(initialPullState(), 0, 0);
    const far = pullMove(armed, 400);
    expect(shouldRefresh(far)).toBe(true);
    // Same gesture, finger returned to the start — no refresh.
    expect(shouldRefresh(pullMove(far, 0))).toBe(false);
  });

  it("resets after the gesture ends", () => {
    expect(pullEnd()).toEqual(initialPullState());
  });
});

describe("progress", () => {
  it("reports 0 to 1 toward the threshold", () => {
    const armed = pullStart(initialPullState(), 0, 0);
    expect(pullProgress(armed)).toBe(0);
    expect(pullProgress(pullMove(armed, PULL_THRESHOLD_PX))).toBeCloseTo(0.5);
    expect(pullProgress(pullMove(armed, 10_000))).toBe(1);
  });
});
