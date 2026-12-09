/**
 * Canonical money module. ALL money in BillingClerk is stored and computed as
 * integer cents — never Float — so values reconcile exactly and never drift.
 * `marginPercent` is a 0–100 percentage (NOT money) and stays a plain number.
 *
 * This is the SINGLE source of settlement truth. (The old Python agent that
 * mirrored these formulas was removed in 8c0fde9 — no mirror exists anymore;
 * if one is ever added back, it needs a parity test against this module.)
 */

export type Cents = number;

/**
 * Thrown when settle()/settleManual() receive money that must never reach the
 * ledger (negative gross, out-of-range margin, driver overpay). Callers catch
 * this to return a 400 (API) or mark a job Failed (cron) instead of a generic
 * 500 — bad money is a client/data error, not a server fault.
 */
export class MoneyError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "MoneyError";
    }
}

/** Parse a complete dollar input without rescuing a numeric prefix. */
export function normalizeDollarInput(
    value: number | string | null | undefined
): string | null {
    if (value == null) return "";
    if (typeof value === "number") {
        return Number.isFinite(value) && value >= 0 ? String(value) : null;
    }
    const trimmed = value.trim();
    if (trimmed === "") return "";
    const match = trimmed.match(
        /^\$?\s*((?:(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?|\.\d+))$/
    );
    if (!match) return null;
    const canonical = match[1].replace(/,/g, "");
    return canonical.startsWith(".") ? `0${canonical}` : canonical;
}

/**
 * Convert a dollars value (from a form field or AI extraction) to integer cents.
 * Accepts "$1,250.50"-style strings. One rounding policy, applied here only.
 */
export function toCents(dollars: number | string | null | undefined): Cents {
    return decimalDollarCents(dollars, false);
}

/** Keep the lenient numeric-prefix contract, but round decimal digits before
 * converting to Number. Signed ties retain Math.round's toward-positive-infinity
 * policy; roundSignedCents remains the separate away-from-zero authority. */
function decimalDollarCents(
    dollars: number | string | null | undefined,
    rejectUnsafe: boolean
): Cents {
    if (dollars == null) return 0;
    if (Object.is(dollars, -0)) return -0;
    const text = typeof dollars === "string" ? dollars.replace(/[$,]/g, "") : String(dollars);
    const numeric = Number.parseFloat(text);
    if (!Number.isFinite(numeric)) {
        if (rejectUnsafe) throw new MoneyError("Amount exceeds safe integer cents.");
        return 0;
    }
    const match = text.trimStart().match(/^([+-]?)(\d+(?:\.\d*)?|\.\d+)(?:[eE]([+-]?\d+))?/);
    if (!match) return 0;
    const negative = match[1] === "-";
    const [whole, fraction = ""] = match[2].split(".");
    const digits = whole + fraction;
    const cut = whole.length + Number(match[3] ?? 0) + 2;
    // Finite parseFloat bounds meaningful exponents; zero with an enormous
    // exponent must also short-circuit before allocating any padding.
    if (!/[1-9]/.test(digits)) return negative ? -0 : 0;
    const integral = cut <= 0 ? "0" : digits.slice(0, cut).padEnd(cut, "0");
    const remainder = cut < 0 ? "0" : digits.slice(cut);
    let cents = BigInt(integral);
    const first = remainder[0] ?? "0";
    if (first > "5" || (first === "5" && (!negative || /[1-9]/.test(remainder.slice(1))))) {
        cents += BigInt(1);
    }
    if (rejectUnsafe && cents > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw new MoneyError("Amount exceeds safe integer cents.");
    }
    return negative ? -Number(cents) : Number(cents);
}

/**
 * toCents for a money field that may be legitimately ABSENT but must never be
 * silently unreadable: null/undefined/"" (absent) → 0 cents; anything PRESENT
 * must be a FULL-STRING positive amount or this throws MoneyError. Use at
 * autonomous ingestion boundaries (bot/OCR) where toCents's silent-0 fallback
 * would book a $0 load indistinguishable from a real one (audit #6);
 * interactive forms keep toCents (a human sees the field). Two deliberate
 * tightenings over toCents: a present zero throws (a rate-con "worth $0" is bad
 * extraction until a human confirms), and strings must be numeric END TO END —
 * parseFloat's prefix-parse must not "rescue" a misextracted date
 * ("12-15-2026" → $12) or unit suffix ("1200 USD / 2 cars" → $1200).
 */
export function toCentsStrict(value: number | string | null | undefined): Cents {
    const normalized = normalizeDollarInput(value);
    if (normalized === null) {
        throw new MoneyError(`toCentsStrict: unreadable money value: ${JSON.stringify(value)}`);
    }
    if (normalized === "") return 0;
    const cents = decimalDollarCents(normalized, true);
    if (cents <= 0) {
        throw new MoneyError(`toCentsStrict: non-positive money value: ${JSON.stringify(value)}`);
    }
    return cents;
}

/** Required human-entered money where an explicit zero is valid. Unlike the
 * positive-only autonomous extraction boundary, zero deductibles/premiums are
 * real values. Absent, negative, unreadable and unsafe amounts are rejected. */
export function toNonnegativeCents(value: number | string): Cents {
    const normalized = normalizeDollarInput(value);
    if (normalized === null || normalized === "" || !Number.isFinite(Number(normalized))) {
        throw new MoneyError("Enter a nonnegative amount in dollars.");
    }
    const cents = decimalDollarCents(normalized, true);
    if (!Number.isSafeInteger(cents) || cents < 0) {
        throw new MoneyError("Amount exceeds safe integer cents.");
    }
    return cents;
}

/** Convert integer cents back to a dollars number (for math/display callers). */
export function toDollars(cents: Cents | null | undefined): number {
    return (cents ?? 0) / 100;
}

/** Format integer cents as a USD string, e.g. 125050 -> "$1,250.50". */
export function formatUSD(cents: Cents | null | undefined): string {
    return ((cents ?? 0) / 100).toLocaleString("en-US", {
        style: "currency",
        currency: "USD",
    });
}

/** Integer cents as a plain decimal string for CSV export, e.g. 125050 ->
 *  "1250.50". CSV cells must stay unformatted (no $, no thousands separators)
 *  so spreadsheets parse them as numbers — this is the ONE sanctioned
 *  cents→decimal-string conversion outside formatUSD; never hand-roll /100. */
export function toCSVDecimal(cents: Cents | null | undefined): string {
    return ((cents ?? 0) / 100).toFixed(2);
}

/**
 * Half-up round a non-integer cents value to whole integer cents. The ONE
 * rounding primitive for cents math that isn't a plain multiply (rate×miles,
 * percentage draws). Half rounds AWAY from zero for positive values (standard
 * accounting half-up), matching Math.round for the non-negative amounts this
 * module deals in. Never inline `Math.round(x)` for money elsewhere — call this
 * so the policy lives in one place.
 */
export function roundCents(cents: number): Cents {
    if (!Number.isFinite(cents)) {
        throw new MoneyError(`roundCents: value must be finite, got ${cents}`);
    }
    return Math.round(cents);
}

/**
 * Half-up rounding for a SIGNED derived money value.
 *
 * `Math.round(-1.5)` is `-1`, which rounds a loss toward zero. That is not the
 * accounting rule described by `roundCents`, and it would make a negative
 * contribution-per-mile look one cent better at every half-cent boundary.
 * Route signed ratios through this helper; non-negative ledger calculations
 * continue to use `roundCents` directly.
 */
export function roundSignedCents(cents: number): Cents {
    if (!Number.isFinite(cents)) {
        throw new MoneyError(`roundSignedCents: value must be finite, got ${cents}`);
    }
    return cents < 0 ? -roundCents(Math.abs(cents)) : roundCents(cents);
}

/**
 * Split an integer-cents total into `parts` installments, half-up, with the
 * LAST part absorbing the rounding remainder so the parts ALWAYS sum back to
 * the exact total (no penny leaks). Each of the first parts is
 * round(total/parts); the last is total − sum(previous). Requires parts >= 1
 * and an integer, non-negative total.
 *
 * Example: splitCents(83334, 2) -> [41667, 41667]; splitCents(100, 3) ->
 * [33, 33, 34] (sum 100). This is the single source for installment/deduction
 * amortization — never hand-divide a total elsewhere.
 */
export function splitCents(totalCents: Cents, parts: number): Cents[] {
    if (!Number.isInteger(totalCents)) {
        throw new MoneyError(`splitCents: totalCents must be an integer, got ${totalCents}`);
    }
    if (totalCents < 0) {
        throw new MoneyError(`splitCents: totalCents must be non-negative, got ${totalCents}`);
    }
    if (!Number.isInteger(parts) || parts < 1) {
        throw new MoneyError(`splitCents: parts must be an integer >= 1, got ${parts}`);
    }
    const per = Math.round(totalCents / parts);
    const result: Cents[] = [];
    let allocated = 0;
    for (let i = 0; i < parts - 1; i++) {
        result.push(per);
        allocated += per;
    }
    result.push(totalCents - allocated); // last absorbs the remainder
    return result;
}

/**
 * OPEN BALANCE on ONE invoice —
 * `grossRate − paidAmountCents − writeOffCents`, in integer cents.
 *
 * THE canonical AR-exposure formula (docs/INBOX_CONTRACT.md §4, owner ruling D6:
 * "exposureCents = open balance = grossRate − paidAmountCents, computed through
 * src/lib/money.ts in integer cents. Never a float, never a re-implemented
 * formula."). It lives HERE, not in the inbox read path, so the money-ranked
 * queue, the R4 crossfoot and any later AR surface all subtract the same way —
 * a second copy is how two screens end up disagreeing by a penny.
 *
 * NOT CLAMPED AT ZERO, deliberately. `Financials.paidAmountCents`'s own schema
 * comment says overpay "is legal and is NEVER clamped — the number is recorded
 * as measured", so an overpaid invoice returns a NEGATIVE open balance. That is
 * a real, reportable fact ("we hold $120 against a $100 invoice"); clamping it
 * to 0 would silently erase a credit the customer is owed.
 *
 * ACC-1 extends the same authority with approved non-cash reductions. The third
 * argument defaults to 0 so pre-ledger callers keep their exact meaning; ledger
 * readers pass the derived `writeOffCents` cache explicitly. Fees are not write-offs.
 *
 * CALLERS MUST NOT PASS a NULL cache AS 0. NULL means UNKNOWN, never "received
 * nothing" (C-5) — a caller with two unknown caches has no measured open balance
 * and must say so instead of calling this helper.
 */
export function openBalanceCents(
    grossCents: Cents,
    paidCents: Cents,
    writeOffCents: Cents = 0
): Cents {
    if (!Number.isInteger(grossCents)) {
        throw new MoneyError(`openBalanceCents: grossCents must be integer cents, got ${grossCents}`);
    }
    if (!Number.isInteger(paidCents)) {
        throw new MoneyError(`openBalanceCents: paidCents must be integer cents, got ${paidCents}`);
    }
    if (!Number.isInteger(writeOffCents)) {
        throw new MoneyError(`openBalanceCents: writeOffCents must be integer cents, got ${writeOffCents}`);
    }
    const totalReduction = paidCents + writeOffCents;
    if (!Number.isSafeInteger(totalReduction)) {
        throw new MoneyError(
            `openBalanceCents: total reduction exceeds safe integer cents (${totalReduction})`
        );
    }
    const open = grossCents - totalReduction;
    if (!Number.isSafeInteger(open)) {
        throw new MoneyError(`openBalanceCents: open balance exceeds safe integer cents (${open})`);
    }
    return open;
}

/**
 * Customer-facing invoice face value: contractual haul rate plus the separately
 * approved accessorial projection. Keeping this named prevents AR/payment code
 * from silently using the settlement gross as the complete invoice amount.
 */
export function invoiceFaceValueCents(
    grossRateCents: Cents,
    invoiceAccessorialCents: Cents = 0
): Cents {
    if (!Number.isSafeInteger(grossRateCents) || grossRateCents < 0) {
        throw new MoneyError(
            `invoiceFaceValueCents: grossRateCents must be non-negative safe integer cents, got ${grossRateCents}`
        );
    }
    if (!Number.isSafeInteger(invoiceAccessorialCents) || invoiceAccessorialCents < 0) {
        throw new MoneyError(
            `invoiceFaceValueCents: invoiceAccessorialCents must be non-negative safe integer cents, got ${invoiceAccessorialCents}`
        );
    }
    const total = grossRateCents + invoiceAccessorialCents;
    if (!Number.isSafeInteger(total)) {
        throw new MoneyError(`invoiceFaceValueCents: total exceeds safe integer cents (${total})`);
    }
    return total;
}

export interface Settlement {
    grossRate: Cents;
    driverPay: Cents;
    netProfit: Cents;
}

export interface CarryForwardSettlement {
    availableCents: Cents;
    payoutCents: Cents;
    closingBalanceCents: Cents;
}

/**
 * Signed contribution from a non-negative gross and a non-negative pay amount.
 *
 * Unlike settleManual, this deliberately permits pay to exceed gross: a
 * guaranteed trip/day rate can make one run loss-making, and that economic fact
 * must remain representable. Inputs and the result still have to be safe integer
 * cents. This is the one authority for that signed subtraction.
 */
export function contributionCents(grossCents: Cents, payCents: Cents): Cents {
    if (!Number.isSafeInteger(grossCents) || grossCents < 0) {
        throw new MoneyError(`contributionCents: gross must be non-negative safe integer cents, got ${grossCents}`);
    }
    if (!Number.isSafeInteger(payCents) || payCents < 0) {
        throw new MoneyError(`contributionCents: pay must be non-negative safe integer cents, got ${payCents}`);
    }
    const contribution = grossCents - payCents;
    if (!Number.isSafeInteger(contribution)) {
        throw new MoneyError("contributionCents: result exceeds safe integer cents");
    }
    return contribution;
}

/**
 * Apply a signed prior balance to this period's signed net pay. Positive funds
 * are paid exactly once; only debt remains to carry into the next statement.
 */
export function settleCarryForward(
    openingBalanceCents: Cents,
    periodNetCents: Cents
): CarryForwardSettlement {
    if (!Number.isInteger(openingBalanceCents) || !Number.isInteger(periodNetCents)) {
        throw new MoneyError("settleCarryForward: balances must be integer cents");
    }
    const availableCents = openingBalanceCents + periodNetCents;
    if (!Number.isSafeInteger(availableCents)) {
        throw new MoneyError("settleCarryForward: balance exceeds safe integer cents");
    }
    const payoutCents = Math.max(0, availableCents);
    return {
        availableCents,
        payoutCents,
        closingBalanceCents: availableCents - payoutCents,
    };
}

export interface AllocationInput {
    allocatedGrossCents: Cents;
    driverPayCents: Cents;
}

/**
 * Validate reviewed per-Load allocations against one Order total and derive
 * every net profit through settleManual. This is the only confirmation formula
 * used by the P6 split writer; callers never hand-sum or re-derive money.
 */
export function confirmAllocationCents(
    orderGrossCents: Cents,
    inputs: readonly AllocationInput[]
): Settlement[] {
    if (!Number.isInteger(orderGrossCents) || orderGrossCents < 0) {
        throw new MoneyError("confirmAllocationCents: Order gross must be non-negative integer cents");
    }
    if (inputs.length < 1) {
        throw new MoneyError("confirmAllocationCents: at least one Load allocation is required");
    }
    const settlements = inputs.map((input) => {
        if (!Number.isInteger(input.allocatedGrossCents) || !Number.isInteger(input.driverPayCents)) {
            throw new MoneyError("confirmAllocationCents: allocations must be integer cents");
        }
        return settleManual(input.allocatedGrossCents, input.driverPayCents);
    });
    const allocated = settlements.reduce((sum, settlement) => sum + settlement.grossRate, 0);
    if (allocated !== orderGrossCents) {
        throw new MoneyError(
            `confirmAllocationCents: allocations ${allocated} do not equal Order gross ${orderGrossCents}`
        );
    }
    return settlements;
}

/**
 * THE canonical settlement formula. `marginPercent` is the COMPANY's cut — the
 * percentage the company/dispatcher keeps as net profit (decided 2026-06-28).
 * The driver gets the remainder. netProfit is always derived as
 * gross - driverPay, so the three values reconcile to the cent.
 *
 * Example: gross $1000, marginPercent 30 -> netProfit $300, driverPay $700.
 *
 * With no/zero margin we cannot infer a split, so the company keeps all of it
 * and driverPay is 0 (callers with an explicit driver pay use settleManual).
 */
export function settle(grossCents: Cents, marginPercent: number | null | undefined): Settlement {
    // Reject impossible money BEFORE it can persist. A billing ledger must never
    // hold a negative gross or a >100% / <0% company cut — those are not "edge
    // cases" to clamp, they are corrupt input. Throw loud; callers turn this into
    // a 400 (API) or a Failed job (cron) so the bad value never reaches the DB.
    if (!Number.isFinite(grossCents) || grossCents < 0) {
        throw new MoneyError(`settle: grossCents must be a non-negative finite number, got ${grossCents}`);
    }
    if (marginPercent != null && (!Number.isFinite(marginPercent) || marginPercent < 0 || marginPercent > 100)) {
        throw new MoneyError(`settle: marginPercent must be within 0–100, got ${marginPercent}`);
    }
    if (marginPercent && marginPercent > 0) {
        const netProfit = Math.round(grossCents * (marginPercent / 100)); // company keep
        return { grossRate: grossCents, driverPay: grossCents - netProfit, netProfit };
    }
    return { grossRate: grossCents, driverPay: 0, netProfit: grossCents };
}

/**
 * Settlement from an explicitly-entered driver pay (manual entry, no margin).
 * Keeps the gross = driverPay + netProfit identity exact.
 */
export function settleManual(grossCents: Cents, driverPayCents: Cents): Settlement {
    // Same ledger guarantee as settle(): no negative gross, no negative driver
    // pay, and the driver can never be paid more than the load grossed (that
    // would persist a negative company profit). Throw rather than silently book
    // a loss-making invoice.
    if (!Number.isFinite(grossCents) || grossCents < 0) {
        throw new MoneyError(`settleManual: grossCents must be a non-negative finite number, got ${grossCents}`);
    }
    if (!Number.isFinite(driverPayCents) || driverPayCents < 0) {
        throw new MoneyError(`settleManual: driverPayCents must be a non-negative finite number, got ${driverPayCents}`);
    }
    if (driverPayCents > grossCents) {
        throw new MoneyError(`settleManual: driverPay (${driverPayCents}) cannot exceed gross (${grossCents})`);
    }
    return { grossRate: grossCents, driverPay: driverPayCents, netProfit: grossCents - driverPayCents };
}
