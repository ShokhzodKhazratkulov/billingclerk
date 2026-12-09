/**
 * The demo-mode "current load overrides" store, split out of
 * `app-provider.tsx` so the M-32 race is assertable in node with no React
 * renderer.
 *
 * `app-provider.tsx`'s `demoLoadOverrides` React state is the RENDER-visible
 * copy, but the offline sync loop can fire two demo commands —
 * `sign-inspection` then `confirm-workflow` — in the SAME synchronous pass,
 * with no render in between. A `useMemo`-derived `loads` array is a snapshot
 * of the LAST commit, so the second command's closure could not see the
 * first command's override no matter how a `setState` updater itself chains:
 * React had not re-rendered yet, so the memo itself was still stale.
 *
 * This store is what actually closes that gap: `commit` mutates `current`
 * synchronously, in-line, before React gets a chance to render, so a
 * `readLoad` one line later in the same tick always sees it. It is a plain
 * object wrapped in a class rather than a bare `{ current }` so
 * `app-provider.tsx` can hold exactly one of these behind a `useRef` and
 * never accidentally reassign the box itself.
 */
import type { MobileLoad } from '@/domain/types';

export type DemoLoadOverrides = Record<string, Partial<MobileLoad>>;

export class DemoLoadOverridesStore {
  current: DemoLoadOverrides = {};

  /**
   * Applies `updater` to the CURRENT overrides (not whatever React's state
   * updater queue happens to hold) and remembers the result. Returns the new
   * map so the caller can also hand it to `setState` for rendering.
   */
  commit(
    updater: (previous: DemoLoadOverrides) => DemoLoadOverrides
  ): DemoLoadOverrides {
    this.current = updater(this.current);
    return this.current;
  }

  /** `base`, patched with whatever override this store holds for its id. */
  readLoad(base: MobileLoad | undefined): MobileLoad | undefined {
    if (!base) return undefined;
    return { ...base, ...this.current[base.id] };
  }
}
