import { describe, expect, it } from 'vitest';
import {
  combinedDriverWorkState,
  driverCoreQueriesSettled,
} from './driver-workspace-contract';

const ok = { hasData: true, error: null };
const empty = { hasData: false, error: null };

describe('driver Trip workspace readiness', () => {
  it('does not render direct Route clear while the Trip snapshot is missing', () => {
    expect(
      combinedDriverWorkState({
        directLoads: ok,
        tripWork: empty,
        requiresTripWork: true,
      }).hasData
    ).toBe(false);
  });

  it('fails closed when Trip work cannot load and no snapshot exists', () => {
    const error = new Error('fetch failed');
    expect(
      combinedDriverWorkState({
        directLoads: ok,
        tripWork: { hasData: false, error },
        requiresTripWork: true,
      })
    ).toEqual({ hasData: false, error });
  });

  it('does not make the driver core settled while Trip work is fetching', () => {
    expect(
      driverCoreQueriesSettled({
        bootstrapFetching: false,
        directLoadsFetching: false,
        tripWorkFetching: true,
        requiresTripWork: true,
      })
    ).toBe(false);
  });

  it('leaves non-driver readiness unchanged', () => {
    expect(
      combinedDriverWorkState({
        directLoads: ok,
        tripWork: empty,
        requiresTripWork: false,
      })
    ).toEqual(ok);
  });
});
