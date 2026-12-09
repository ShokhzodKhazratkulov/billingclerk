import { buildEmailContent } from "@/lib/email-content";
import { formatUSD } from "@/lib/money";

interface StatementEmailVm {
  header: { company: { name: string } };
  meta: { statementNumber: number | null; workPeriodLabel: string };
  moneySummary: { netPayCents: number; payoutCents: number; closingBalanceCents: number };
}

export function buildStatementEmailContent(vm: StatementEmailVm) {
  const ref = vm.meta.statementNumber != null ? `#${vm.meta.statementNumber}` : vm.meta.workPeriodLabel;
  return buildEmailContent({
    subject: `Settlement statement ${ref} from ${vm.header.company.name}`,
    title: "Your settlement statement",
    preview: `${vm.header.company.name} sent your statement for ${vm.meta.workPeriodLabel}. The PDF is attached.`,
    blocks: [
      { kind: "paragraph", text: `${vm.header.company.name} sent your settlement statement ${ref}. The PDF is attached.` },
      { kind: "details", rows: [
        { label: "Work period", value: vm.meta.workPeriodLabel },
        { label: "Net pay", value: formatUSD(vm.moneySummary.netPayCents) },
        { label: "Payout", value: formatUSD(vm.moneySummary.payoutCents) },
        { label: "Closing balance", value: formatUSD(vm.moneySummary.closingBalanceCents) },
      ] },
      { kind: "paragraph", text: "Review the attached statement for loads, deductions, and balances carried forward. Contact your company if something needs clarification." },
      { kind: "note", text: "The payout shown is the amount on this statement. This email does not confirm that a payment has been sent." },
    ],
  });
}
