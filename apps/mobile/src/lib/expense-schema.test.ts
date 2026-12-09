import { describe, expect, it } from 'vitest';
import { expenseListResponseSchema } from './schemas';

const payload = {
  expenses: [],
  summary: {
    submittedCount: 0,
    submittedCents: 0,
    approvedCents: 0,
    truncated: false,
  },
};

describe('expenseListResponseSchema', () => {
  it('reads the server-decided canSubmit flag', () => {
    expect(
      expenseListResponseSchema.parse({ ...payload, canSubmit: true }).canSubmit
    ).toBe(true);
    expect(
      expenseListResponseSchema.parse({ ...payload, canSubmit: false })
        .canSubmit
    ).toBe(false);
  });

  it('degrades to list-only against an API that predates the flag', () => {
    // An app binary can run ahead of a not-yet-deployed API. Missing flag =
    // no submit form, never a parse failure that blanks the whole screen.
    expect(expenseListResponseSchema.parse(payload).canSubmit).toBe(false);
  });
});
