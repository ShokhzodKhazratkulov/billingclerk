import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * Owner bot — P0-4: the `paid:` callback is idempotent (audit §2 P0-4, defect
 * class C-7). The updateMany carries invoiceStatus:{not:"Paid"} so a double-tap /
 * Telegram callback re-delivery cannot re-stamp paidDate on an already-Paid
 * invoice. A count===0 with an existing Paid row answers "Already marked paid" (a
 * benign replay) rather than the not-found error.
 *
 * The owner bot must construct (new Bot("") throws), so we set a token. The heavy
 * handler/report/view/invoice imports buildBot pulls at module load are mocked to
 * inert stubs — the `paid:` callback path exercises only withOrg + the tx, which
 * we control. The allowlist middleware is replaced with a pass-through that stamps
 * ctx.orgId (the real one reads an env allowlist + resolveOrg; not what's under
 * test). Assertions read the recorded outgoing API calls (answerCallbackQuery /
 * editMessageText), the driver-bot.test.ts idiom.
 */
vi.hoisted(() => {
  process.env.TELEGRAM_BOT_TOKEN = "123:owner-test-token";
});

// Pass-through allowlist: stamp orgId + role, always continue.
vi.mock("@/lib/telegram/allowlist", () => ({
  allowlist: async (ctx: Record<string, unknown>, next: () => Promise<void>) => {
    ctx.orgId = "org1";
    ctx.tgRole = "owner";
    await next();
  },
}));

// withOrg runs the callback against the scenario tx we install per test.
let currentTx: unknown;
vi.mock("@/lib/with-org", () => ({
  withOrg: vi.fn(async (_o: string, fn: (tx: unknown) => unknown) => fn(currentTx)),
}));

// Inert stubs for the heavy graph buildBot imports (never called on a paid: tap).
vi.mock("@/lib/telegram/handlers", () => ({
  handleDocument: vi.fn(),
  handleVoice: vi.fn(),
  handleText: vi.fn(),
}));
vi.mock("@/lib/telegram/reports", () => ({
  unbilledRows: vi.fn(), unbilledText: vi.fn(), overdueRows: vi.fn(), todayData: vi.fn(),
  todayRichHtml: vi.fn(), dailyDigestText: vi.fn(), loadMargin: vi.fn(), revenueData: vi.fn(),
  revenueText: vi.fn(), revenueRichHtml: vi.fn(), driverRows: vi.fn(), loadRows: vi.fn(),
  customerRows: vi.fn(),
}));
vi.mock("@/lib/telegram/views", () => ({
  unbilledView: vi.fn(), overdueView: vi.fn(), driversView: vi.fn(), loadsView: vi.fn(),
  customersView: vi.fn(),
}));
vi.mock("@/lib/invoice", () => ({ createInvoice: vi.fn() }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
const governedAssignment = vi.hoisted(() => vi.fn());
const postPaymentMock = vi.hoisted(() => vi.fn(async (
  _tx: unknown,
  _orgId: string,
  args: { financialsId: string; amountCents: number },
) => ({
  payment: { id: "payment1", orgId: "org1", financialsId: args.financialsId },
  recompute: {
    before: { paidAmountCents: null, writeOffCents: null },
    after: { paidAmountCents: args.amountCents, writeOffCents: 0 },
    becamePaid: true,
    becameUnpaid: false,
  },
  deduplicated: false,
})));
vi.mock("@/lib/loads/assign-driver", () => ({
  assignLoadDriver: governedAssignment,
}));
vi.mock("@/lib/payments/post-payment", () => ({
  postPayment: postPaymentMock,
}));

import type { Bot } from "grammy";
import type { Update } from "grammy/types";
import { PostPaymentError } from "@/lib/payments/payment-errors";
import { assignDriver, buildBot, OWNER_BOT_HELP, setAuditedBotPreference } from "./bot";

describe("owner bot public identity", () => {
  it("uses Haulspan Command in the user-visible help surface", () => {
    expect(OWNER_BOT_HELP).toContain("<b>Haulspan Command</b>");
  });
});

// makeBot: construct the owner bot (buildBot, no network) and record every
// outgoing API call. botInfo is supplied so handleUpdate works without init().
function makeBot(): { bot: Bot; calls: Array<{ method: string; payload: Record<string, unknown> }> } {
  const bot = buildBot() as unknown as Bot;
  const calls: Array<{ method: string; payload: Record<string, unknown> }> = [];
  bot.api.config.use(async (_prev, method, payload) => {
    calls.push({ method, payload: payload as Record<string, unknown> });
    return { ok: true, result: true } as never;
  });
  bot.botInfo = {
    id: 123, is_bot: true, first_name: "Owner", username: "billingclerk_bot",
  } as unknown as typeof bot.botInfo;
  return { bot, calls };
}

let update_id = 1;
function callbackWith(data: string): Update {
  return {
    update_id: update_id++,
    callback_query: {
      id: "cb1",
      from: { id: 555, is_bot: false, first_name: "T" },
      chat_instance: "ci",
      data,
      message: {
        message_id: 1,
        date: Math.floor(Date.now() / 1000),
        chat: { id: 555, type: "private", first_name: "T" },
        text: "overdue card",
      },
    },
  } as unknown as Update;
}
function paidCallback(loadId: string): Update {
  return callbackWith(`paid:${loadId}`);
}
function snoozeCallback(loadId: string): Update {
  return callbackWith(`snooze:${loadId}`);
}

/** A tx whose financials.updateMany reports `updatedCount` matched rows, and whose
 *  findFirst returns a row carrying `existingStatus` + `grossRate` (or null for
 *  not-found). NOTE the mark-paid path now calls findFirst TWICE-shaped: once up
 *  front to read grossRate for the default-full-gross paidAmountCents write, and
 *  again (only on count===0) to disambiguate already-Paid vs not-found. One mock
 *  answers both — it returns the same row shape, which carries both fields.
 *  auditLog.create is exposed so the real logAction (P1 audit-trail) lands here. */
function txWith(
  updatedCount: number,
  existingStatus: string | null,
  grossRate = 100000,
  invoiceAccessorialCents = 0,
) {
  return {
    $queryRaw: vi.fn(async () => existingStatus === null ? [] : [{ id: "fin1" }]),
    financials: {
      updateMany: vi.fn<
        (arg: { where: Record<string, unknown>; data: Record<string, unknown> }) => Promise<{ count: number }>
      >(async () => ({ count: updatedCount })),
      findFirst: vi.fn(async () =>
        existingStatus === null ? null : {
          id: "fin1",
          invoiceStatus: existingStatus,
          grossRate,
          invoiceAccessorialCents,
          paidAmountCents: existingStatus === "Paid" ? grossRate : null,
          load: { paymentMethod: "BILL" },
        }
      ),
    },
    auditLog: {
      create: vi.fn<(arg: { data: Record<string, unknown> }) => Promise<unknown>>(async () => ({})),
    },
  };
}

const answer = (calls: Array<{ method: string; payload: Record<string, unknown> }>) =>
  calls.find((c) => c.method === "answerCallbackQuery");

beforeEach(() => {
  vi.clearAllMocks();
});

describe("owner bot — paid: callback idempotency (P0-4)", () => {
  it("marks paid on the FIRST tap (updateMany matched a not-yet-Paid row)", async () => {
    currentTx = txWith(1, "Invoiced");
    const { bot, calls } = makeBot();
    await bot.handleUpdate(paidCallback("load1"));
    const a = answer(calls)!;
    expect(a).toBeTruthy();
    expect(String(a.payload.text)).toMatch(/Marked paid/i);
    expect(postPaymentMock).toHaveBeenCalledWith(
      currentTx,
      "org1",
      expect.objectContaining({ financialsId: "fin1", amountCents: 100000, actorKind: "telegram" }),
    );
  });

  it("answers 'Already marked paid' on a DOUBLE-tap (0 rows matched, row is Paid)", async () => {
    currentTx = txWith(0, "Paid");
    const { bot, calls } = makeBot();
    await bot.handleUpdate(paidCallback("load1"));
    const a = answer(calls)!;
    expect(String(a.payload.text)).toMatch(/Already marked paid/i);
    expect(postPaymentMock).not.toHaveBeenCalled();
  });

  it("answers not-found when 0 rows matched and NO financials row exists", async () => {
    currentTx = txWith(0, null);
    const { bot, calls } = makeBot();
    await bot.handleUpdate(paidCallback("ghost"));
    const a = answer(calls)!;
    expect(String(a.payload.text)).toMatch(/no longer exists/i);
  });

  it("AR substrate: defaults paidAmountCents to the FULL grossRate on a mark-paid (no amount field)", async () => {
    // The bot's ✅ Mark paid button has no amount input → record the documented
    // default: paidAmountCents = the invoice's full gross (paid in full).
    currentTx = txWith(1, "Invoiced", 185000);
    const { bot } = makeBot();
    await bot.handleUpdate(paidCallback("load1"));
    expect(postPaymentMock).toHaveBeenCalledWith(
      currentTx,
      "org1",
      expect.objectContaining({ amountCents: 185000 }),
    );
  });

  it("defaults the amount-less mark-paid action to the full invoice face including accessorials", async () => {
    currentTx = txWith(1, "Invoiced", 185000, 25000);
    const { bot } = makeBot();

    await bot.handleUpdate(paidCallback("load1"));

    expect(postPaymentMock).toHaveBeenCalledWith(
      currentTx,
      "org1",
      expect.objectContaining({ amountCents: 210000 }),
    );
  });

  it("answers a typed retryable pause during the payment-ledger cutover", async () => {
    currentTx = txWith(1, "Invoiced");
    postPaymentMock.mockRejectedValueOnce(new PostPaymentError(
      "cutover_pending",
      "Payment posting is briefly paused while the ledger cutover finishes",
    ));
    const { bot, calls } = makeBot();

    await bot.handleUpdate(paidCallback("load1"));

    const a = answer(calls)!;
    expect(String(a.payload.text)).toMatch(/retry in 30 seconds/i);
    const edit = calls.find((call) => call.method === "editMessageText");
    expect(String(edit?.payload.text)).toMatch(/was not changed/i);
  });
});

describe("owner bot — P1 audit trail on paid:/snooze: callbacks", () => {
  it("logs financials.paid.bot in the SAME tx on a real flip, linked to the Telegram user (id only)", async () => {
    const tx = txWith(1, "Invoiced");
    currentTx = tx;
    const { bot } = makeBot();
    await bot.handleUpdate(paidCallback("load1"));
    expect(tx.auditLog.create).toHaveBeenCalledTimes(1);
    const data = tx.auditLog.create.mock.calls[0][0].data;
    expect(data.action).toBe("financials.paid.bot");
    expect(data.entityId).toBe("load1");
    // Telegram from-user id (555) linked via systemActor, id only — never a token.
    expect(data.userId).toBe("system:telegram:555");
    expect(data.role).toBe("system");
  });

  it("does NOT log financials.paid.bot on a benign replay (already-Paid, count 0)", async () => {
    const tx = txWith(0, "Paid");
    currentTx = tx;
    const { bot } = makeBot();
    await bot.handleUpdate(paidCallback("load1"));
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });

  it("logs financials.snooze.bot in the SAME tx when a row moved", async () => {
    const tx = txWith(1, null);
    currentTx = tx;
    const { bot } = makeBot();
    await bot.handleUpdate(snoozeCallback("load9"));
    expect(tx.auditLog.create).toHaveBeenCalledTimes(1);
    const data = tx.auditLog.create.mock.calls[0][0].data;
    expect(data.action).toBe("financials.snooze.bot");
    expect(data.entityId).toBe("load9");
    expect(data.userId).toBe("system:telegram:555");
  });

  it("does NOT log financials.snooze.bot when the load was not found (count 0)", async () => {
    const tx = txWith(0, null);
    currentTx = tx;
    const { bot } = makeBot();
    await bot.handleUpdate(snoozeCallback("ghost"));
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });
});

describe("owner bot — remaining operator mutation receipts", () => {
  it.each([
    ["digest", "tg_digest:org1"],
    ["invoiceEmail", "email_invoice:org1"],
    ["statementEmail", "email_statement:org1"],
  ] as const)("audits the %s setting in the same AppConfig transaction", async (key, expectedKey) => {
    let value = "off";
    const tx = {
      appConfig: {
        findUnique: vi.fn(async ({ where }: { where: { key: string } }) => {
          expect(where.key).toBe(expectedKey);
          return { value };
        }),
        upsert: vi.fn(async ({ update }: { update: { value: string } }) => {
          value = update.value;
          return {};
        }),
      },
      auditLog: {
        create: vi.fn<(arg: { data: Record<string, unknown> }) => Promise<unknown>>(
          async () => ({})
        ),
      },
    };
    currentTx = tx;

    await setAuditedBotPreference({
      orgId: "org1",
      telegramUserId: 555,
      key,
      enabled: true,
    });

    expect(tx.appConfig.upsert).toHaveBeenCalled();
    expect(tx.auditLog.create).toHaveBeenCalledTimes(1);
    const data = tx.auditLog.create.mock.calls[0][0].data as Record<string, unknown>;
    expect(data).toMatchObject({
      action: "settings.deliveryPreference.update",
      entityType: "AppConfig",
      entityId: key,
      userId: "system:telegram:555",
    });
    expect(JSON.parse(String(data.changes))).toEqual({
      before: { [key]: false },
      after: { [key]: true },
    });
  });

  it("routes /assign through the governed assignment service", async () => {
    governedAssignment.mockResolvedValueOnce({
      ok: true,
      changed: true,
      previousDriverId: "driver-old",
      message: "✅ Load L1 assigned to New Driver.",
      load: { id: "load1", driverId: "driver-new" },
    });
    const reply = vi.fn(async () => ({}));

    await assignDriver({ reply }, "org1", "L1", "New Driver", 555);

    expect(governedAssignment).toHaveBeenCalledWith({
      actor: expect.objectContaining({
        orgId: "org1",
        userId: "system:telegram:555",
      }),
      loadRef: "L1",
      driverName: "New Driver",
      route: "telegram /assign",
    });
    expect(reply).toHaveBeenCalledWith("✅ Load L1 assigned to New Driver.");
  });
});
