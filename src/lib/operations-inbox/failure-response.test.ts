import { describe, expect, it } from "vitest";
import { operationsSendFailureResponse } from "./failure-response";
import type { OperationsInboxSendFailureReason } from "./send";

/**
 * Every refusal carries a MACHINE code beside its human sentence.
 *
 * Without one, a client wanting its own copy for "that driver is no longer on
 * this load" has nothing to switch on but the English string — so the surfaces
 * show the raw developer text to a dispatcher. The list below is enumerated
 * rather than derived from the union: a table built from the same source it
 * checks agrees with itself, and the point is to fail when a NEW reason is
 * added without a code.
 */
const REASONS: Array<[OperationsInboxSendFailureReason, number]> = [
  ["forbidden", 403],
  ["target_required", 409],
  ["driver_not_found", 404],
  ["load_not_found", 404],
  ["conversation_not_found", 404],
  ["assignment_conflict", 409],
  ["idempotency_collision", 409],
];

describe("operationsSendFailureResponse", () => {
  it.each(REASONS)("%s carries { error, code } and status %i", async (reason, status) => {
    const res = operationsSendFailureResponse({ ok: false, reason });
    expect(res.status).toBe(status);

    const body = (await res.json()) as Record<string, unknown>;
    expect(body.code).toBe(reason);
    expect(typeof body.error).toBe("string");
    expect((body.error as string).length).toBeGreaterThan(0);
    // Exactly the two keys — a refusal is not a place to leak anything else.
    expect(Object.keys(body).sort()).toEqual(["code", "error"]);
  });

  it("gives every reason its OWN human sentence", async () => {
    const sentences = await Promise.all(
      REASONS.map(async ([reason]) => {
        const body = (await operationsSendFailureResponse({
          ok: false,
          reason,
        }).json()) as { error: string };
        return body.error;
      })
    );
    // A shared sentence across two reasons is how a code and its copy drift.
    expect(new Set(sentences).size).toBe(REASONS.length);
  });
});
