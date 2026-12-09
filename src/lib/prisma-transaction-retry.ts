/** Retry only an acquisition failure, before application work has started.
 * Callers must recompute any absolute-deadline budget on every attempt. */
export async function retryTransactionStart<T>(
  start: (markStarted: () => void) => Promise<T>
): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    let started = false;
    try {
      return await start(() => { started = true; });
    } catch (error) {
      const candidate = error as { code?: unknown; message?: unknown } | null;
      if (
        started || attempt >= 2 ||
        candidate?.code !== "P2028" ||
        typeof candidate.message !== "string" ||
        !candidate.message.includes("Unable to start a transaction in the given time")
      ) {
        throw error;
      }
    }
  }
}
