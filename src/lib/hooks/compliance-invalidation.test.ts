import { beforeEach, describe, expect, it, vi } from "vitest";

const query = vi.hoisted(() => ({ invalidateQueries: vi.fn() }));

vi.mock("@tanstack/react-query", () => ({
  useMutation: vi.fn((options: unknown) => options),
  useQuery: vi.fn(),
  useQueryClient: vi.fn(() => ({ invalidateQueries: query.invalidateQueries })),
}));

import { complianceExpiringKeyRoot } from "./use-compliance";
import { driversKey } from "./use-loads";
import {
  complianceDocsKey,
  complianceVersionsKeyRoot,
  useArchiveComplianceSlot,
  useCreateComplianceVersion,
  useRestoreComplianceSlot,
  useUploadComplianceVersion,
  type ComplianceSubject,
} from "./use-compliance-docs";

interface CapturedMutation {
  onSuccess?: (data?: unknown) => void;
}

const SUBJECT: ComplianceSubject = { type: "Driver", id: "drv_1" };

beforeEach(() => query.invalidateQueries.mockClear());

/**
 * C-4 cache coherence. Replaces driver-compliance-invalidation.test.ts
 * (deleted — its subject, the retired DriverDocument mutations, was removed
 * in PR #430, F-2; the DriverDocument TABLE itself follows the release-1/2
 * contract, client stopped selecting it in release 1, PR #435; dropped in
 * release 2 migration 20260829160000). Same pattern (hoisted invalidateQueries mock, call the returned
 * onSuccess, assert the ORDERED call list) as that file's :1-40.
 *
 * Four compliance mutations, each invalidating, IN ORDER: the subject's
 * slot list, driversKey (the profile card reads its driver from the shared
 * ['drivers'] list — use-driver-profile.ts), complianceExpiringKeyRoot (the
 * nav badge), and complianceVersionsKeyRoot (D1/L3-F1/L4-F1 — the OPEN
 * drawer's version history; falsified by deleting the 4th call → red, see
 * FALSIFICATION-RECEIPTS.md).
 */
describe("compliance cache coherence", () => {
  it("useCreateComplianceVersion invalidates slots, roster, the nav badge, then every open drawer's history", () => {
    const mutation = useCreateComplianceVersion(SUBJECT) as unknown as CapturedMutation;
    mutation.onSuccess?.({ doc: { id: "doc_1" }, version: { id: "v_1" } });
    expect(query.invalidateQueries.mock.calls).toEqual([
      [{ queryKey: complianceDocsKey(SUBJECT) }],
      [{ queryKey: driversKey }],
      [{ queryKey: complianceExpiringKeyRoot }],
      [{ queryKey: complianceVersionsKeyRoot }],
    ]);
  });

  it("useUploadComplianceVersion invalidates slots, roster, the nav badge, then every open drawer's history", () => {
    const mutation = useUploadComplianceVersion(SUBJECT) as unknown as CapturedMutation;
    mutation.onSuccess?.({ doc: { id: "doc_1" }, version: { id: "v_2" } });
    expect(query.invalidateQueries.mock.calls).toEqual([
      [{ queryKey: complianceDocsKey(SUBJECT) }],
      [{ queryKey: driversKey }],
      [{ queryKey: complianceExpiringKeyRoot }],
      [{ queryKey: complianceVersionsKeyRoot }],
    ]);
  });

  it("useArchiveComplianceSlot invalidates slots, roster, the nav badge, then every open drawer's history", () => {
    const mutation = useArchiveComplianceSlot(SUBJECT) as unknown as CapturedMutation;
    mutation.onSuccess?.({ success: true });
    expect(query.invalidateQueries.mock.calls).toEqual([
      [{ queryKey: complianceDocsKey(SUBJECT) }],
      [{ queryKey: driversKey }],
      [{ queryKey: complianceExpiringKeyRoot }],
      [{ queryKey: complianceVersionsKeyRoot }],
    ]);
  });

  it("useRestoreComplianceSlot (G1) invalidates slots, roster, the nav badge, then every open drawer's history", () => {
    const mutation = useRestoreComplianceSlot(SUBJECT) as unknown as CapturedMutation;
    mutation.onSuccess?.({ success: true });
    expect(query.invalidateQueries.mock.calls).toEqual([
      [{ queryKey: complianceDocsKey(SUBJECT) }],
      [{ queryKey: driversKey }],
      [{ queryKey: complianceExpiringKeyRoot }],
      [{ queryKey: complianceVersionsKeyRoot }],
    ]);
  });

  it("a Truck-subject mutation invalidates ITS OWN complianceDocsKey, distinct from another truck's (FLT-1 Units tab) — falsified by subjectKeyPart returning subject.type alone", () => {
    const truckA: ComplianceSubject = { type: "Truck", id: "truck_a" };
    const truckB: ComplianceSubject = { type: "Truck", id: "truck_b" };
    expect(complianceDocsKey(truckA)).not.toEqual(complianceDocsKey(truckB));

    const mutation = useCreateComplianceVersion(truckA) as unknown as CapturedMutation;
    mutation.onSuccess?.({ doc: { id: "doc_1" }, version: { id: "v_1" } });
    expect(query.invalidateQueries.mock.calls[0]).toEqual([{ queryKey: complianceDocsKey(truckA) }]);
    expect(query.invalidateQueries.mock.calls[0]).not.toEqual([{ queryKey: complianceDocsKey(truckB) }]);
  });
});
