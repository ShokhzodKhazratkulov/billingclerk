import type { BrokerLoad } from "@/components/broker-loads-table";

// Mirrors CustomerAR + BrokerAging in src/lib/customer.ts; money fields are
// integer cents / plain numbers, formatted only at the render edge.
export type CustomerAR = {
  id: string;
  name: string;
  contactName: string | null;
  email: string | null;
  phone: string | null;
  mcNumber: string | null;
  paymentTerms: string | null;
  creditLimitCents: number | null;
  status: string;
  blocklistNote: string | null;
  openCount: number;
  owedCents: number;
  pastDueCount: number;
  pastDueCents: number;
  oldestPastDueDays: number;
  nextDueDays: number | null;
  aging: {
    current: number;
    d31_60: number;
    d61_90: number;
    d90plus: number;
  };
  avgDaysToPay: number | null;
  onTimePct: number | null;
  lastPaidDate: string | null;
  lifetimeLoads: number;
  lifetimeRevenueCents: number;
  loads: BrokerLoad[];
};
