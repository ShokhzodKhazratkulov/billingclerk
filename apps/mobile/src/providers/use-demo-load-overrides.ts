import { useRef, useState } from 'react';
import { visibleDemoLoads } from '@/domain/fixtures';
import type { AppRole, MobileLoad } from '@/domain/types';
import { DemoLoadOverridesStore, type DemoLoadOverrides } from './demo-overrides';
import { useStableCallback } from './use-stable-callback';

/**
 * `app-provider.tsx`'s demo-load-override plumbing, split out at the 600-LOC
 * ratchet — the same reason `demo-signatures.ts` and `demo-workflow.ts` live
 * on their own. The actual M-32 fix logic (the ref-backed store itself) is in
 * `demo-overrides.ts`, framework-free and node-testable; this hook is only
 * the wiring that a React component needs to hold one.
 */
export function useDemoLoadOverrides(demoRole: AppRole) {
  const [demoLoadOverrides, setDemoLoadOverrides] = useState<DemoLoadOverrides>({});
  const storeRef = useRef(new DemoLoadOverridesStore());
  const commitDemoLoadOverrides = useStableCallback(
    (updater: (previous: DemoLoadOverrides) => DemoLoadOverrides) => {
      const next = storeRef.current.commit(updater);
      setDemoLoadOverrides(next); // for render only; `next` is already current
      return next;
    }
  );
  const demoLoadWithOverrides = useStableCallback((loadId: string) =>
    storeRef.current.readLoad(
      visibleDemoLoads(demoRole).find((candidate) => candidate.id === loadId)
    )
  );
  return {
    demoLoadOverrides,
    commitDemoLoadOverrides,
    demoLoadWithOverrides,
  } as {
    demoLoadOverrides: DemoLoadOverrides;
    commitDemoLoadOverrides: (
      updater: (previous: DemoLoadOverrides) => DemoLoadOverrides
    ) => DemoLoadOverrides;
    demoLoadWithOverrides: (loadId: string) => MobileLoad | undefined;
  };
}
