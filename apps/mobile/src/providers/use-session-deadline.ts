import { useEffect, useState } from 'react';

const SESSION_READY_DEADLINE_MS = 12_000;

/** Let an offline cold start leave the session-loading splash after one budget. */
export function useSessionDeadline(sessionIsPending: boolean): boolean {
  const [deadlinePassed, setDeadlinePassed] = useState(false);
  useEffect(() => {
    if (!sessionIsPending) return;
    const timer = setTimeout(
      () => setDeadlinePassed(true),
      SESSION_READY_DEADLINE_MS
    );
    return () => {
      clearTimeout(timer);
      setDeadlinePassed(false);
    };
  }, [sessionIsPending]);
  return deadlinePassed;
}
