"use client";

import { Checkbox } from "@/components/kit/checkbox";
import { DatePicker } from "@/components/kit/date-picker";
import { Label } from "@/components/kit/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/kit/select";
import {
  postAccidentTestEligibility,
  postAccidentTestRequiredByRule,
  type PostAccidentTestFacts,
} from "@/lib/accidents/rules";

type TriageKey =
  | "operatedOnPublicRoadInCommerce"
  | "part382CoveredAndSafetySensitive"
  | "excludedActivityOnly";

function TriageSelect({
  label,
  value,
  disabled,
  onChange,
}: {
  label: string;
  value: boolean | null;
  disabled: boolean;
  onChange: (value: boolean | null) => void;
}) {
  return (
    <div className="grid gap-1.5">
      <Label>{label}</Label>
      <Select
        value={value === null ? "unknown" : value ? "yes" : "no"}
        onValueChange={(next) =>
          onChange(next === "unknown" ? null : next === "yes")
        }
        disabled={disabled}
      >
        <SelectTrigger aria-label={label}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="unknown">Needs review</SelectItem>
          <SelectItem value="yes">Yes</SelectItem>
          <SelectItem value="no">No</SelectItem>
        </SelectContent>
      </Select>
    </div>
  );
}

export function AccidentTestTriage({
  facts,
  policyRequired,
  completedOn,
  canAdjudicate,
  disabled,
  onFactChange,
  onPolicyChange,
  onCompletedChange,
}: {
  facts: PostAccidentTestFacts;
  policyRequired: boolean;
  completedOn: string;
  canAdjudicate: boolean;
  disabled: boolean;
  onFactChange: (key: TriageKey, value: boolean | null) => void;
  onPolicyChange: (value: boolean) => void;
  onCompletedChange: (value: string) => void;
}) {
  const eligibility = postAccidentTestEligibility(facts);
  const ruleRequired = postAccidentTestRequiredByRule(facts);
  const testableDriver =
    Boolean(facts.driverNameSnapshot?.trim()) &&
    facts.driverCondition !== "Fatality";
  const effectiveRequired = ruleRequired || policyRequired;
  const status = !facts.driverNameSnapshot?.trim()
    ? "Record the involved driver's durable name before deciding a testing requirement."
    : facts.driverCondition === "Fatality"
      ? "§382.303 applies only to surviving drivers."
      : eligibility === "Unknown"
        ? "Eligibility needs DER/compliance review; unknown is never treated as a federal 'not required' decision."
        : eligibility === "NotEligible"
          ? "The recorded scope facts make §382.303(b) inapplicable."
          : ruleRequired
            ? "A controlled-substances test is required by the recorded §382.303(b) facts."
            : "The recorded eligible facts do not trigger §382.303(b).";

  return (
    <div className="space-y-3 rounded-md border border-border p-3">
      <div>
        <p className="text-sm font-medium">Controlled-substances testing triage</p>
        <p className="text-xs text-muted-foreground">{status}</p>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <TriageSelect
          label="CMV operated on a public road in commerce"
          value={facts.operatedOnPublicRoadInCommerce}
          disabled={disabled}
          onChange={(value) =>
            onFactChange("operatedOnPublicRoadInCommerce", value)
          }
        />
        <TriageSelect
          label="Driver is subject to Part 382 and was performing safety-sensitive functions for this CMV"
          value={facts.part382CoveredAndSafetySensitive}
          disabled={disabled}
          onChange={(value) =>
            onFactChange("part382CoveredAndSafetySensitive", value)
          }
        />
        <TriageSelect
          label="Occurrence involved only an excluded activity"
          value={facts.excludedActivityOnly}
          disabled={disabled}
          onChange={(value) => onFactChange("excludedActivityOnly", value)}
        />
      </div>
      <p className="text-xs text-muted-foreground">
        Excluded-only examples include boarding/alighting, cargo loading or
        unloading, and certain passenger-vehicle occurrences. Have the DER or
        compliance owner confirm uncertain scope.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Checkbox
          id="accident-drug-required"
          checked={effectiveRequired}
          onCheckedChange={(value) => onPolicyChange(value === true)}
          disabled={
            disabled || !canAdjudicate || ruleRequired || !testableDriver
          }
        >
          Controlled-substances test required
          {ruleRequired
            ? " — §382.303(b)"
            : policyRequired
              ? " — carrier policy"
              : ""}
        </Checkbox>
        <div className="grid gap-1.5">
          <Label htmlFor="accident-drug-test-completed">
            Controlled-substances test completed
          </Label>
          <DatePicker
            id="accident-drug-test-completed"
            value={completedOn || undefined}
            onChange={(value) => onCompletedChange(value ?? "")}
            disabled={disabled || !canAdjudicate || !effectiveRequired}
            ariaLabel="Controlled-substances test completed"
          />
        </div>
      </div>
    </div>
  );
}
