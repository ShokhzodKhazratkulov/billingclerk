import { useCallback, useEffect, useRef } from 'react';

/** Stable identity with a body that always sees the latest render. */
export function useStableCallback<T extends (...args: never[]) => unknown>(callback: T) {
  const latest = useRef(callback);
  useEffect(() => {
    latest.current = callback;
  });
  return useCallback(
    (...args: Parameters<T>) => latest.current(...args),
    []
  ) as T;
}
