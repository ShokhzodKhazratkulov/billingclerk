import { describe, expect, it, vi } from "vitest";

/**
 * The condition reconciliation contract (defect F6, class C-42).
 *
 * Every rule here is one the sign route cannot express: that route has no test
 * file, so a parser or an ordering left inline in it is reachable only through
 * a full multipart request against a signed inspection.
 */
import {
  damageDeleteOutcome,
  parseDeclaredRemovedMarks,
  reconcileConditionMarks,
  reconciliationAuditFragment,
  removeReconciledConditionMarks,
} from "./inspection-condition-reconcile";
import type { Db } from "./inspection-core";

describe("parseDeclaredRemovedMarks — absent, unreadable, and read are three facts", () => {
  it("treats an absent field as NOT DECLARED, never as an empty removal", () => {
    // The legacy path. Every binary older than this build, and the web capture
    // page, send nothing — and "remove nothing" is the only safe reading.
    expect(parseDeclaredRemovedMarks(null)).toEqual({ declared: false });
    expect(parseDeclaredRemovedMarks(undefined)).toEqual({ declared: false });
    expect(parseDeclaredRemovedMarks("")).toEqual({ declared: false });
    expect(parseDeclaredRemovedMarks("   ")).toEqual({ declared: false });
  });

  it("reads a JSON array of ids and de-duplicates it", () => {
    expect(parseDeclaredRemovedMarks('["a","b","a"]')).toEqual({
      declared: true,
      unreadable: false,
      ids: ["a", "b"],
    });
  });

  it("reads an EMPTY array as a declaration that removed nothing", () => {
    // Distinguishable from absent by design, so the audit row can say which
    // clients speak the contract even when they had nothing to retire.
    expect(parseDeclaredRemovedMarks("[]")).toEqual({
      declared: true,
      unreadable: false,
      ids: [],
    });
  });

  it("poisons the WHOLE declaration on one bad entry, never applying a partial", () => {
    // Skipping the bad entry would apply a removal the device never described,
    // and a partial edit to a legal document is worse than no edit.
    for (const raw of ['["a",1]', '["a",null]', '["a",""]', '["a","  "]', '["a",{}]']) {
      expect(parseDeclaredRemovedMarks(raw)).toEqual({
        declared: true,
        unreadable: true,
      });
    }
  });

  it("marks a non-JSON, non-array or non-string field unreadable", () => {
    expect(parseDeclaredRemovedMarks("not json")).toEqual({
      declared: true,
      unreadable: true,
    });
    expect(parseDeclaredRemovedMarks('{"a":1}')).toEqual({
      declared: true,
      unreadable: true,
    });
    // A multipart part can be a File. `formData.get` types it as
    // FormDataEntryValue, so this is the shape a hand-built request produces.
    expect(parseDeclaredRemovedMarks(new Blob(["[]"]))).toEqual({
      declared: true,
      unreadable: true,
    });
  });

  it("marks an absurdly long declaration unreadable rather than refusing it", () => {
    const huge = JSON.stringify(
      Array.from({ length: 1_001 }, (_unused, index) => `mark_${index}`)
    );
    expect(parseDeclaredRemovedMarks(huge)).toEqual({
      declared: true,
      unreadable: true,
    });
  });
});

describe("reconcileConditionMarks — what survives the signature", () => {
  it("removes the declared subset and counts what is left", () => {
    expect(
      reconcileConditionMarks({
        liveIds: ["m1", "m2", "m3"],
        declared: { declared: true, unreadable: false, ids: ["m2"] },
      })
    ).toEqual({ effectiveMarks: 2, removeIds: ["m2"] });
  });

  it("brings the phase to ZERO marks when every live mark was retired", () => {
    // The attestation case. `effectiveMarks: 0` is what lets an honest driver
    // who recorded a mark by mistake, removed it and then reported no damage
    // keep the clean claim they actually made.
    expect(
      reconcileConditionMarks({
        liveIds: ["m1"],
        declared: { declared: true, unreadable: false, ids: ["m1"] },
      })
    ).toEqual({ effectiveMarks: 0, removeIds: ["m1"] });
  });

  it("treats an id the server does not hold as a NO-OP, not an error", () => {
    // A delete whose acknowledgement was lost is exactly this shape, and its
    // intent is already satisfied. Refusing here would strand a SIGNATURE on a
    // request that asked for a state the row is already in — the same reasoning
    // `deleteDamage` applies to `damage_not_found` on the mobile client.
    expect(
      reconcileConditionMarks({
        liveIds: ["m1"],
        declared: { declared: true, unreadable: false, ids: ["gone", "m1"] },
      })
    ).toEqual({ effectiveMarks: 0, removeIds: ["m1"] });
  });

  it("removes NOTHING and counts every row when the client did not declare", () => {
    expect(
      reconcileConditionMarks({
        liveIds: ["m1", "m2"],
        declared: { declared: false },
      })
    ).toEqual({ effectiveMarks: 2, removeIds: [] });
  });

  it("degrades an UNREADABLE declaration to the legacy path", () => {
    // Fail-safe, and the direction matters: a 4xx here is terminal on the
    // native client, so a client bug that mangles the field must cost a
    // reconciliation, never the driver's signature.
    expect(
      reconcileConditionMarks({
        liveIds: ["m1", "m2"],
        declared: { declared: true, unreadable: true },
      })
    ).toEqual({ effectiveMarks: 2, removeIds: [] });
  });
});

describe("removeReconciledConditionMarks — the DELETE route's semantics, mirrored", () => {
  function fakeTx() {
    const photoUpdateMany = vi.fn(async (args: unknown) => {
      void args;
      return { count: 1 };
    });
    const damageDeleteMany = vi.fn(async (args: unknown) => {
      void args;
      return { count: 1 };
    });
    const order: string[] = [];
    return {
      order,
      photoUpdateMany,
      damageDeleteMany,
      tx: {
        inspectionPhoto: {
          updateMany: vi.fn(async (args: unknown) => {
            order.push("unlink");
            return photoUpdateMany(args as never);
          }),
        },
        inspectionDamage: {
          deleteMany: vi.fn(async (args: unknown) => {
            order.push("delete");
            return damageDeleteMany(args as never);
          }),
        },
      } as unknown as Db,
    };
  }

  it("UNLINKS the close-ups before deleting, and hard-deletes the marks", async () => {
    // Measured from DELETE /api/inspect/damage, not assumed: the damageId FK is
    // ON DELETE NO ACTION, so deleting a mark that still has a close-up would
    // 500 — and the photo is kept because the driver did take it.
    // InspectionDamage carries no status/void column, so removal is a hard
    // delete there and must be a hard delete here.
    const fake = fakeTx();
    await removeReconciledConditionMarks(
      "org_a",
      "insp_1",
      "Pickup",
      ["m1", "m2"],
      fake.tx
    );
    expect(fake.order).toEqual(["unlink", "delete"]);
    expect(fake.photoUpdateMany).toHaveBeenCalledWith({
      where: {
        orgId: "org_a",
        inspectionId: "insp_1",
        phase: "Pickup",
        damageId: { in: ["m1", "m2"] },
      },
      data: { damageId: null },
    });
    expect(fake.damageDeleteMany).toHaveBeenCalledWith({
      where: {
        id: { in: ["m1", "m2"] },
        orgId: "org_a",
        inspectionId: "insp_1",
        phase: "Pickup",
      },
    });
  });

  it("writes NOTHING when there is nothing to remove", async () => {
    const fake = fakeTx();
    await removeReconciledConditionMarks("org_a", "insp_1", "Pickup", [], fake.tx);
    expect(fake.order).toEqual([]);
  });
});

describe("damageDeleteOutcome — existence is asked before the seal", () => {
  it("answers MISSING for a row that is already gone, signed or not", () => {
    // The F6 settle. A mark the SIGN transaction reconciled away draws this,
    // the route turns it into 404 `damage_not_found`, `deleteDamage` treats it
    // as the state it asked for, and the stranded command reaches `done`
    // instead of `blocked`. Asking the seal first turned this into a bare 409,
    // which is terminal for the life of the install.
    expect(damageDeleteOutcome({ exists: false, sealed: true })).toBe("missing");
    expect(damageDeleteOutcome({ exists: false, sealed: false })).toBe("missing");
  });

  it("keeps a genuinely POST-SIGN removal terminal", () => {
    // A mark that still exists on a signed phase is the seal doing its job.
    expect(damageDeleteOutcome({ exists: true, sealed: true })).toBe("signed");
  });

  it("deletes on the ordinary pre-sign path", () => {
    expect(damageDeleteOutcome({ exists: true, sealed: false })).toBe("delete");
  });
});

describe("reconciliationAuditFragment — the legal record of what the signature removed", () => {
  it("OMITS the key entirely for a client that declared nothing", () => {
    // Keeps every legacy signature's audit row byte-identical, so a key that
    // appears only on the rows it explains stays scannable.
    expect(reconciliationAuditFragment({ declared: false }, [])).toEqual({});
  });

  it("records what was declared and what actually left", () => {
    expect(
      reconciliationAuditFragment(
        { declared: true, unreadable: false, ids: ["m1", "gone"] },
        ["m1"]
      )
    ).toEqual({ conditionMarksRemoved: { declared: 2, removed: ["m1"] } });
  });

  it("records a declaration this server could not read", () => {
    // The one signal that a client shipped a broken declaration. The fail-safe
    // is silent by design — the signature succeeds — so without this the
    // degradation back to F6 would leave no trace anywhere.
    expect(
      reconciliationAuditFragment({ declared: true, unreadable: true }, [])
    ).toEqual({
      conditionMarksRemoved: { declared: "unreadable", removed: [] },
    });
  });

  it("records a declaration that had nothing to remove", () => {
    expect(
      reconciliationAuditFragment({ declared: true, unreadable: false, ids: [] }, [])
    ).toEqual({ conditionMarksRemoved: { declared: 0, removed: [] } });
  });
});
