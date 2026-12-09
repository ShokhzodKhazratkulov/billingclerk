/**
 * ZERO-server-import client contract for representing incomplete paid fallback
 * attempts. HTTP 200 means the intake request was handled, not necessarily that
 * the external extractor completed; the UI must preserve the operator's source.
 */
export interface ReconIntakeFallbackState {
  aiFallbackDeferred: boolean;
  aiFallbackUnavailable: boolean;
}

export function incompleteReconIntakeMessage(
  result: ReconIntakeFallbackState
): string | null {
  if (result.aiFallbackUnavailable) {
    return "AI extraction did not complete safely. Your pasted text was kept — review it and retry.";
  }
  if (result.aiFallbackDeferred) {
    return "AI extraction was deferred by the run time limit. Your pasted text was kept — retry.";
  }
  return null;
}
