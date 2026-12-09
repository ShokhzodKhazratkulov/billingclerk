import type { WorkspaceQueryState } from './workspace-availability';

export function combinedDriverWorkState(input: {
  directLoads: WorkspaceQueryState;
  tripWork: WorkspaceQueryState;
  requiresTripWork: boolean;
}): WorkspaceQueryState {
  return {
    hasData:
      input.directLoads.hasData &&
      (!input.requiresTripWork || input.tripWork.hasData),
    error:
      input.directLoads.error ??
      (input.requiresTripWork ? input.tripWork.error : null),
  };
}

export function driverCoreQueriesSettled(input: {
  bootstrapFetching: boolean;
  directLoadsFetching: boolean;
  tripWorkFetching: boolean;
  requiresTripWork: boolean;
}): boolean {
  return (
    !input.bootstrapFetching &&
    !input.directLoadsFetching &&
    (!input.requiresTripWork || !input.tripWorkFetching)
  );
}
