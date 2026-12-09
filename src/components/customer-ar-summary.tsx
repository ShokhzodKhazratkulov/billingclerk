import { Card } from "@/components/kit/card";
import { InfoHint } from "@/components/kit/info-hint";
import { formatUSD } from "@/lib/money";
import { cn } from "@/lib/utils";

interface CustomerArSummaryProps {
  totalOwed: number;
  totalPastDue: number;
  noEmailCents: number;
  noEmailCount: number;
}

export function CustomerArSummary({
  totalOwed,
  totalPastDue,
  noEmailCents,
  noEmailCount,
}: CustomerArSummaryProps) {
  return (
    <div className="grid grid-cols-2 gap-4 md:grid-cols-3">
      <Card className="p-4">
        <div className="flex items-center gap-1 text-xs text-muted-foreground">
          Total open AR
          <InfoHint
            label="Total open AR"
            what="Every unpaid invoice you've sent, regardless of age — the whole open balance owed to you."
            why="Your total receivables. Some is current (not yet due) and some is past due — the Past due tile beside this one is the slice that's already late."
          />
        </div>
        <div className="text-lg font-semibold tabular-nums">
          {formatUSD(totalOwed)}
        </div>
      </Card>
      <Card className="p-4">
        <div className="flex items-center gap-1 text-xs text-muted-foreground">
          Past due
          <InfoHint
            label="Past due"
            what="Invoices that are 1+ day past their due date and still unpaid — any lateness at all counts here."
            why="Money you should already have. This uses the 1+ day cutoff, so it's broader than the dashboard's Overdue (31+) card; work the oldest first."
          />
        </div>
        <div className="text-lg font-semibold text-destructive tabular-nums">
          {formatUSD(totalPastDue)}
        </div>
      </Card>
      {/* AR stuck behind a missing email. Tinted only when there's real risk;
          stays neutral at $0 so it doesn't cry wolf on a clean book. */}
      <Card
        className={cn(
          "p-4",
          noEmailCents > 0 && "border-warning/40 bg-warning-bg/40",
        )}
      >
        <div className="text-xs text-muted-foreground">Owed, no AP email</div>
        <div
          className={cn(
            "text-lg font-semibold tabular-nums",
            noEmailCents > 0 ? "text-warning" : "text-muted-foreground",
          )}
        >
          {formatUSD(noEmailCents)}
          {noEmailCount > 0 && (
            <span className="text-xs font-normal text-muted-foreground">
              {" · "}
              {noEmailCount} broker{noEmailCount > 1 ? "s" : ""}
            </span>
          )}
        </div>
      </Card>
    </div>
  );
}
