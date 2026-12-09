import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

// The `no-restricted-syntax` selectors are declared ONCE here and composed per
// override below. A path-scoped override cannot say "off" for this rule: flat
// config replaces the whole rule entry, so `"no-restricted-syntax": "off"`
// disables EVERY selector in that path, not the one the override is about.
// That is how the <table> exemption silently switched off the AgentAction
// guard (and vice versa). Each override now re-declares the selectors it still
// wants, so exempting one guard can never disable another.
const NO_BARE_TABLE = {
  selector: "JSXOpeningElement[name.name='table']",
  message:
    "Bare <table> is banned. Use the shared Ant-backed DataTable for interactive grids, or a reviewed direct Ant Table for a bounded semantic list, so sticky headers, a11y, selection, and virtualization stay on the design-system substrate.",
};

// D-2026-0719-45: react-hook-form's handleSubmit(onValid) with NO second
// (onInvalid) callback turns every validation failure into a silently dead
// submit button — the operator gets zero feedback when the failing field is
// off-screen. Every form must pass an onInvalid that surfaces the error
// (toast) and scrolls the first invalid control into view (see
// load-review-form.tsx for the pattern).
const HANDLE_SUBMIT_NEEDS_ON_INVALID = {
  selector: "CallExpression[callee.name='handleSubmit'][arguments.length=1]",
  message:
    "handleSubmit(onValid) without an onInvalid callback silently swallows validation failures (DEFECT_LOG D-2026-0719-45). Pass a second callback that toasts + scrolls to the first invalid field.",
};

// NEEDS_ATTENTION_AGENT_IMPLEMENTATION_PLAN.md §0.1: "Phase 2 may not begin
// until every AgentAction writer has an explicit projection strategy and a
// static guard can prevent new bypass writes." Phase 1 has NO
// NeedsAttentionItem projection writer yet, so this matches `prisma.agentAction.*`
// AND the `tx.agentAction.*` transaction-client form (any base identifier —
// matched structurally via the middle `.agentAction` member, not by the
// object's name) for the mutating verbs.
//
// KNOWN GAPS, stated rather than implied: a delegate alias
// (`const a = tx.agentAction; a.create(...)`), a destructure
// (`const { agentAction } = tx`), and computed access (`tx["agentAction"]`)
// all bypass this selector. It is a speed bump against the accidental new
// writer, not a capability boundary — the real enforcement is the Phase 2
// projection-aware repository plus review.
const NO_DIRECT_AGENT_ACTION_WRITE = {
  selector:
    "CallExpression[callee.object.property.name='agentAction'][callee.property.name=/^(create|createMany|update|updateMany|upsert|delete|deleteMany)$/]",
  message:
    "Direct AgentAction write outside the approved allowlist (NEEDS_ATTENTION_AGENT_IMPLEMENTATION_PLAN.md Phase 2 gate: every AgentAction writer needs an explicit projection strategy before new writers are allowed). Pre-existing writer? Add its file to the AgentAction-writer allowlist override in eslint.config.mjs with a comment. New code? Route it through the approved projection-aware repository once Phase 2 lands — do not write AgentAction directly.",
};

// The other half of the Phase 2 gate (plan line 1223: "extend the static guard
// so a new direct write fails CI"). `NeedsAttentionItem` is a PROJECTION, not
// business truth — a write that does not go through
// `src/lib/needs-attention/project.ts` skips the §7 state mapping, the §23
// priority policy, the fingerprint, the version-bump rule (plan line 413) and
// the credential attribution (C-19), all of which are exactly the things a
// hand-rolled `tx.needsAttentionItem.update(...)` at a call site would omit.
//
// Same structural shape (and the same stated gaps: an alias, a destructure or
// computed access all slip past) as NO_DIRECT_AGENT_ACTION_WRITE above. It is a
// speed bump against the accidental second writer, not a capability boundary.
//
// ONE MORE STATED GAP, and the widest: RAW SQL. `tx.$executeRaw`,
// `$executeRawUnsafe`, `$queryRaw` and a `prisma.$transaction` carrying any of
// them can `INSERT INTO "NeedsAttentionItem"` / `UPDATE` / `DELETE FROM` it
// without ever naming the `needsAttentionItem` delegate, so this selector is
// structurally blind to them. The projection's own migration uses raw SQL by
// necessity, and `verify-agent/run.ts` already uses `$executeRaw` for savepoint
// control beside a projection write — so this is not a hypothetical shape in
// this codebase. Raw-SQL writers are governed by review and by the RLS policy,
// not by this lint.
const NO_DIRECT_ATTENTION_ITEM_WRITE = {
  selector:
    "CallExpression[callee.object.property.name='needsAttentionItem'][callee.property.name=/^(create|createMany|update|updateMany|upsert|delete|deleteMany)$/]",
  message:
    "Direct NeedsAttentionItem write outside the sanctioned writers (src/lib/needs-attention/project.ts for anything SOURCE-derived; src/lib/needs-attention/command-store.ts for the Phase 4 decision lifecycle only). Projection writes go through projectAttentionUpserts / projectAttentionRetires (NEEDS_ATTENTION_AGENT_IMPLEMENTATION_PLAN.md Phase 2, line 1222: 'centralize creates/updates through projection-aware helpers in the same tenant transaction') — they own the §7 state mapping, the signed priority policy, the source fingerprint, the version-bump rule and the C-19 credential attribution. Decision writes go through claimItemForDecision / settleAttentionItem, which touch no source-derived column and carry their own CAS.",
};

// R2 fix + DEFECT_LOG C-17. TWO selectors at TWO scopes — measured, not guessed.
//
// A repo-wide ban on `.outcome === <any literal>` would break ~14 legitimate,
// unrelated sites (gmail/sync.ts, gmail/push-message-processing.ts,
// recon-agent/run.ts's "amount-mismatch", loads/inspections/send/route.ts,
// invoices/call/route.ts, cod-server.ts, settlements statement page…) — every one
// of them a different union that happens to use the field name `outcome`. And a
// repo-wide ban on only the RETIRED literals is not enough for AR, because
// `!== "accepted"` would sail through it while keeping the identical single-value
// filter the rename exists to force someone to re-read.
//
// So: the legacy-literal tripwire is REPO-WIDE (measured: zero non-AR sites
// compare a `.outcome` member to "sent"/"bounced", so it costs nothing today and
// fires the moment a consumer keeps the retired vocabulary anywhere), and the
// stricter no-raw-compare is scoped to AR modules only.
const NO_LEGACY_DUNNING_OUTCOME_LITERAL = {
  selector:
    'BinaryExpression[operator=/^[!=]==$/]:matches(' +
    '[left.property.name="outcome"][right.value=/^(sent|bounced)$/],' +
    '[right.property.name="outcome"][left.value=/^(sent|bounced)$/])',
  message:
    'The dunning outcome vocabulary no longer contains "sent"/"bounced" (R2 fix + DEFECT_LOG C-17). ' +
    "It is accepted|unknown|failed|not-sent|skipped-*|recorded — use the predicates in " +
    "src/lib/ar-agent/outcome.ts (countsTowardEscalationLevel / countsTowardCooldown / countsTowardBlastCap).",
};

// AR consumers ONLY. `[raw=/^["'`]/]` restricts this to STRING literals, so
// `result.outcome === null` (decide.ts) is untouched. A `switch` over the
// outcome is deliberately NOT matched: an exhaustive per-value COPY table (the
// Telegram surface, dunningOutcomeToast itself) is legitimate and unavoidable —
// what this bans is the drive-by equality filter standing in for one of the three
// ladder/cooldown/cap questions, which is the exact C-17 shape that produced
// three duplicated `=== "sent"` filters.
const NO_RAW_DUNNING_OUTCOME_COMPARE = {
  selector:
    'BinaryExpression[operator=/^[!=]==$/]:matches(' +
    '[left.property.name="outcome"][right.type="Literal"][right.raw=/^["\'`]/],' +
    '[right.property.name="outcome"][left.type="Literal"][left.raw=/^["\'`]/])',
  message:
    "Compare a dunning outcome through the predicates in src/lib/ar-agent/outcome.ts, never to a literal " +
    "(DEFECT_LOG C-17: the fix landed in the helper and three call sites kept their own filter). " +
    "An exhaustive per-value copy table may use a switch.",
};

// FND-1. write.ts owns the supersede transaction (fixed lock order slot →
// outgoing → incoming, C-57). A second writer that inserts a version directly
// takes the locks in whatever order its author happened to pick, and — because
// withOrg is a real interactive transaction holding every lock to COMMIT — two
// such writers on one tenant is an ABBA cycle PostgreSQL resolves by killing
// one. It would also skip the consent gate (C-2) and the docClass copy.
//
// STATED GAPS, in the house style of NO_DIRECT_AGENT_ACTION_WRITE above: a
// delegate alias, a destructure, computed access and raw SQL all slip past.
// This is a speed bump against the accidental second writer, not a capability
// boundary; the real enforcement is write.ts being the only importer and
// compliance-single-writer.test.ts asserting it.
const NO_DIRECT_COMPLIANCE_WRITE = {
  selector:
    "CallExpression[callee.object.property.name=/^(complianceDoc|complianceDocVersion)$/][callee.property.name=/^(create|createMany|update|updateMany|upsert|delete|deleteMany)$/]",
  message:
    "Direct ComplianceDoc/ComplianceDocVersion write. Route it through upsertSlotAndVersion/archiveSlot in src/lib/compliance/write.ts, which owns the fixed lock order (C-57), the server-side consent gate (C-2) and the docClass copy the parent FK checks.",
};

// FND-2's exactly-once marker. Speed bump, not a capability boundary — the
// real enforcement is alert-marker.ts being the only importer plus
// compliance-alert-single-writer.test.ts.
const NO_DIRECT_COMPLIANCE_ALERT_WRITE = {
  // G4/L3-F4: Prisma 7 adds createManyAndReturn/updateManyAndReturn — the old
  // enumerated list (create|createMany|update|updateMany|upsert|delete|
  // deleteMany) never matched those verbs, so a second writer using either
  // would bypass this selector entirely. The pattern below matches every
  // create/update/delete verb shape, including the *AndReturn forms.
  selector:
    "CallExpression[callee.object.property.name='complianceAlertSent'][callee.property.name=/^((create|update)(Many)?(AndReturn)?|upsert|delete(Many)?)$/]",
  message:
    "Direct ComplianceAlertSent write. Route it through markComplianceAlertSent in src/lib/compliance/alert-marker.ts, which owns the exactly-once semantics (C-7) and the unique-violation classification the C-48 re-arm argument depends on.",
};

// SAF-4a. Speed bump, not a capability boundary — the real enforcement is
// claim-single-writer.test.ts (delegate + raw-SQL scans, comment-stripped).
const NO_DIRECT_CLAIM_WRITE = {
  selector:
    "CallExpression[callee.object.property.name=/^(claim|claimDamageLink|claimCost)$/][callee.property.name=/^((create|update)(Many)?(AndReturn)?|upsert|delete(Many)?)$/]",
  message:
    "Direct Claim/ClaimDamageLink/ClaimCost write. Route it through src/lib/claims/{claim,claim-evidence,claim-costs}.ts, which own the lock order (C-57), the transition table (C-2), the C-30 snapshots and the idempotent number.",
};
// SAF-5's single writer. Speed bump, not a capability boundary — the real
// enforcement is write.ts being the only importer plus
// roadside-single-writer.test.ts (delegate + raw-SQL scans, comments stripped).
// Verb pattern matches every create/update/delete shape incl. Prisma 7's
// *AndReturn forms (G4/L3-F4 lesson above).
const NO_DIRECT_ROADSIDE_WRITE = {
  selector:
    "CallExpression[callee.object.property.name=/^(roadsideInspection|roadsideViolation)$/][callee.property.name=/^((create|update)(Many)?(AndReturn)?|upsert|delete(Many)?)$/]",
  message:
    "Direct RoadsideInspection/RoadsideViolation write. Route it through src/lib/roadside/write.ts, which owns the inspection->violation lock order (C-57), the server-derived rollup (C-2) and the transition table.",
};

// SAF-6's single writer. The delegate guard is intentionally duplicated by
// accident-single-writer.test.ts, which also scans raw SQL after stripping
// comments (C-40/C-57/C-62). Keep every Prisma 7 create/update/delete verb
// shape covered here for Accident and its AccidentPoliceReport history links;
// only src/lib/accidents/write.ts is exempt below.
const NO_DIRECT_ACCIDENT_WRITE = {
  selector:
    "CallExpression[callee.object.property.name=/^(accident|accidentPoliceReport)$/][callee.property.name=/^((create|update)(Many)?(AndReturn)?|upsert|delete(Many)?)$/]",
  message:
    "Direct Accident/AccidentPoliceReport write. Route it through src/lib/accidents/write.ts, which owns the register number, the §382.303 derivation, report history, storage receipts, archive/claims refusal and optimistic versions.",
};

// The complete report history is append-only, including inside the sanctioned
// aggregate writer. The general ban below handles every other file.
const NO_NON_APPEND_ACCIDENT_REPORT_WRITE = {
  selector:
    "CallExpression[callee.object.property.name='accidentPoliceReport'][callee.property.name=/^((update)(Many)?(AndReturn)?|upsert|delete(Many)?|createMany(AndReturn)?)$/]",
  message:
    "AccidentPoliceReport history is append-only. Create one link per attachment; never update, upsert, bulk-create or delete retained history.",
};
const NO_DIRECT_WORK_ORDER_WRITE = {
  selector:
    "CallExpression[callee.object.property.name=/^(workOrder|workOrderLine)$/][callee.property.name=/^((create|update)(Many)?(AndReturn)?|upsert|delete(Many)?)$/]",
  message:
    "Direct WorkOrder/WorkOrderLine write. Route it through src/lib/maintenance/write.ts, which owns the order row lock (C-57), the server-derived totalCents (C-2/C-5), the transition table and the defect handoff.",
};
const NO_DIRECT_FUEL_WRITE = {
  selector:
    "CallExpression[callee.object.property.name='fuelTransaction'][callee.property.name=/^((create|update)(Many)?(AndReturn)?|upsert|delete(Many)?)$/]",
  message:
    "Direct FuelTransaction write. Route it through src/lib/fuel/write.ts, which owns the void tombstone, the charged-back freeze and the fingerprinted import (C-5/C-7).",
};

const NO_DIRECT_DRUG_ALCOHOL_WRITE = {
  selector:
    "CallExpression[callee.object.property.name=/^(drugAlcoholTest|drugAlcoholPoolMembership)$/][callee.property.name=/^((create|update)(Many)?(AndReturn)?|upsert|delete(Many)?)$/]",
  message:
    "Direct DrugAlcoholTest/DrugAlcoholPoolMembership write. Route it through src/lib/drug-alcohol/write.ts, which owns the void tombstone, the Pending⇔resultOn rule and the one-open-membership SAVEPOINT (SAF-7, C-7).",
};

const NO_DIRECT_INSURANCE_WRITE = {
  selector:
    "CallExpression[callee.object.property.name='insurancePolicy'][callee.property.name=/^((create|update)(Many)?(AndReturn)?|upsert|delete(Many)?)$/]",
  message:
    "Direct InsurancePolicy write. Route it through src/lib/insurance/write.ts, which owns the term rule on the merged row and the cancellation freeze (SAF-3).",
};

const NO_DIRECT_NOTIFICATION_WRITE = {
  selector:
    "CallExpression[callee.object.property.name=/^(notificationRule|notificationDelivery)$/][callee.property.name=/^((create|update)(Many)?(AndReturn)?|upsert|delete(Many)?)$/]",
  message:
    "Direct NotificationRule/NotificationDelivery write. Route it through src/lib/notifications/write.ts, which owns the ON CONFLICT DO NOTHING claim (C-7) and the email-outcome record (FND-2).",
};

const NO_DIRECT_ESCROW_WRITE = {
  selector:
    "CallExpression[callee.object.property.name='driverEscrowAccount'][callee.property.name=/^((create|update)(Many)?(AndReturn)?|upsert|delete(Many)?)$/]",
  message:
    "Direct DriverEscrowAccount write. Route it through src/lib/escrow/write.ts, which owns the count-checked release consume/restore the settlement finalize and void depend on (ACC-8).",
};

const NO_DIRECT_IFTA_WRITE = {
  selector:
    "CallExpression[callee.object.property.name='iftaMileageEntry'][callee.property.name=/^((create|update)(Many)?(AndReturn)?|upsert|delete(Many)?)$/]",
  message:
    "Direct IftaMileageEntry write. Route it through src/lib/ifta/write.ts, which owns the (truck, quarter, jurisdiction) upsert and the audited before/after miles (Wave D IFTA).",
};

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // a11y regression net (Phase 1, additive). eslint-config-next already
  // REGISTERS eslint-plugin-jsx-a11y (its own flat block sets `plugins: {
  // "jsx-a11y": ... }` at warn level). We must NOT re-declare that plugin key —
  // flat config throws "Cannot redefine plugin 'jsx-a11y'" if two blocks both
  // put it under `plugins`. Instead we add a rules-only override block that
  // references the already-registered instance by its string rule ids, layered
  // AFTER nextVitals so these win on precedence.
  //
  // Tier 1 → ERROR: high-signal correctness rules that are (verified) not fired
  // anywhere in the current tree, so raising them breaks nothing today and
  // fails the build if a future change regresses.
  // Tier 2 → WARN: additions Next leaves off. The codebase has hand-rolled
  // dropdowns/rows with click handlers on non-interactive elements; setting
  // these to error would flood the hard eslint gate, so they stay warn until a
  // later phase migrates those call sites to real primitives.
  {
    rules: {
      // Tier 1 — error
      "jsx-a11y/alt-text": "error",
      "jsx-a11y/aria-props": "error",
      "jsx-a11y/aria-proptypes": "error",
      "jsx-a11y/aria-unsupported-elements": "error",
      "jsx-a11y/role-has-required-aria-props": "error",
      "jsx-a11y/role-supports-aria-props": "error",
      // Tier 2 — warn (Next leaves these off entirely)
      "jsx-a11y/label-has-associated-control": "warn",
      "jsx-a11y/click-events-have-key-events": "warn",
      "jsx-a11y/no-static-element-interactions": "warn",
    },
  },
  // C-21 bit twice: a handler's static value import of its specialist engine
  // closes engine → projection → registry → handler. Lazy registry creation
  // prevents early binding reads but cannot stop an async loader/mock on that
  // cycle from waiting on itself. Type-only imports erase at runtime and are
  // safe; executable engine access must use call-time dynamic import.
  {
    files: [
      "src/lib/needs-attention/handlers/verify.ts",
      "src/lib/needs-attention/handlers/recon.ts",
      "src/lib/needs-attention/handlers/ar.ts",
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              regex: "(^|/)(verify|recon|ar)-agent/decide(?:\\.[cm]?[jt]sx?)?$",
              allowTypeImports: true,
              message: "C-21: dynamically import specialist decision engines inside decide(), never at handler module scope.",
            },
          ],
        },
      ],
    },
  },
  // Phase 4b — ban bare JSX <table>. Every data table must route through the
  // shared <DataTable>/<Table> primitive (sticky header, a11y, selection,
  // virtualization live there ONCE). A raw <table> re-opens all of that per
  // call site. This is the enforcement half of the dispatch→DataTable
  // migration: printable documents use semantic layout tables for their
  // browser-print/PDF artifact, not for the interactive data grid. Those exact
  // files are the only sanctioned exceptions in the path-scoped allowlist.
  {
    rules: {
      "no-restricted-syntax": [
        "error",
        NO_DIRECT_ESCROW_WRITE,
        NO_DIRECT_NOTIFICATION_WRITE,
        NO_DIRECT_INSURANCE_WRITE,
        NO_DIRECT_COMPLIANCE_WRITE,
        NO_DIRECT_COMPLIANCE_ALERT_WRITE,
        NO_DIRECT_CLAIM_WRITE,
        NO_BARE_TABLE,
        HANDLE_SUBMIT_NEEDS_ON_INVALID,
        NO_DIRECT_AGENT_ACTION_WRITE,
        NO_DIRECT_ATTENTION_ITEM_WRITE,
        NO_LEGACY_DUNNING_OUTCOME_LITERAL,
        NO_DIRECT_ROADSIDE_WRITE,
        NO_DIRECT_ACCIDENT_WRITE,
        NO_DIRECT_WORK_ORDER_WRITE,
        NO_DIRECT_FUEL_WRITE,
        NO_DIRECT_IFTA_WRITE,
        NO_DIRECT_DRUG_ALCOHOL_WRITE,
      ],
    },
  },
  // Sanctioned <table> exceptions: printable documents only.
  {
    files: [
      "src/components/statement-document.tsx",
      "src/components/invoice-document.tsx",
      "src/components/trips/trip-report-workspace.tsx",
    ],
    rules: {
      // Exempts ONLY the <table> ban. The other guards stay on here.
      "no-restricted-syntax": [
        "error",
        NO_DIRECT_ESCROW_WRITE,
        NO_DIRECT_NOTIFICATION_WRITE,
        NO_DIRECT_INSURANCE_WRITE,
        NO_DIRECT_COMPLIANCE_WRITE,
        NO_DIRECT_COMPLIANCE_ALERT_WRITE,
        NO_DIRECT_CLAIM_WRITE,
        HANDLE_SUBMIT_NEEDS_ON_INVALID,
        NO_DIRECT_AGENT_ACTION_WRITE,
        NO_DIRECT_ATTENTION_ITEM_WRITE,
        NO_LEGACY_DUNNING_OUTCOME_LITERAL,
        NO_DIRECT_ROADSIDE_WRITE,
        NO_DIRECT_ACCIDENT_WRITE,
        NO_DIRECT_WORK_ORDER_WRITE,
        NO_DIRECT_FUEL_WRITE,
        NO_DIRECT_IFTA_WRITE,
        NO_DIRECT_DRUG_ALCOHOL_WRITE,
      ],
    },
  },
  // The sanctioned ComplianceDoc/ComplianceDocVersion writer (§4.7). write.ts
  // itself calls complianceDocVersion.updateMany/create (the supersede-then-
  // insert transaction) and complianceDoc.updateMany (archiveSlot), so it
  // necessarily trips its own selector. Exempts ONLY the compliance-write ban;
  // every other guard stays on here, per the file's own header rule (never
  // "no-restricted-syntax": "off").
  {
    files: ["src/lib/compliance/write.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        NO_DIRECT_ESCROW_WRITE,
        NO_DIRECT_NOTIFICATION_WRITE,
        NO_DIRECT_INSURANCE_WRITE,
        NO_DIRECT_COMPLIANCE_ALERT_WRITE,
        NO_DIRECT_CLAIM_WRITE,
        NO_BARE_TABLE,
        HANDLE_SUBMIT_NEEDS_ON_INVALID,
        NO_DIRECT_AGENT_ACTION_WRITE,
        NO_DIRECT_ATTENTION_ITEM_WRITE,
        NO_LEGACY_DUNNING_OUTCOME_LITERAL,
        NO_DIRECT_ROADSIDE_WRITE,
        NO_DIRECT_ACCIDENT_WRITE,
        NO_DIRECT_WORK_ORDER_WRITE,
        NO_DIRECT_FUEL_WRITE,
        NO_DIRECT_IFTA_WRITE,
        NO_DIRECT_DRUG_ALCOHOL_WRITE,
      ],
    },
  },
  // The sanctioned ComplianceAlertSent writer (§4.6). alert-marker.ts's
  // markComplianceAlertSent necessarily trips its own selector. Exempts ONLY
  // the alert-write ban; the compliance-doc-write ban and every other guard
  // stay on here — this file never touches ComplianceDoc/ComplianceDocVersion.
  {
    files: ["src/lib/compliance/alert-marker.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        NO_DIRECT_ESCROW_WRITE,
        NO_DIRECT_NOTIFICATION_WRITE,
        NO_DIRECT_INSURANCE_WRITE,
        NO_DIRECT_COMPLIANCE_WRITE,
        NO_DIRECT_CLAIM_WRITE,
        NO_BARE_TABLE,
        HANDLE_SUBMIT_NEEDS_ON_INVALID,
        NO_DIRECT_AGENT_ACTION_WRITE,
        NO_DIRECT_ATTENTION_ITEM_WRITE,
        NO_LEGACY_DUNNING_OUTCOME_LITERAL,
        NO_DIRECT_ROADSIDE_WRITE,
        NO_DIRECT_ACCIDENT_WRITE,
        NO_DIRECT_WORK_ORDER_WRITE,
        NO_DIRECT_FUEL_WRITE,
        NO_DIRECT_IFTA_WRITE,
        NO_DIRECT_DRUG_ALCOHOL_WRITE,
      ],
    },
  },
  // The sanctioned RoadsideInspection/RoadsideViolation writer (SAF-5, ARCH-SPEC-tree2 §4.7).
  // write.ts necessarily trips its own selector (lockInspection + violation
  // delegates + the rollup update). Exempts ONLY the roadside-write ban; every
  // other guard stays on here.
  {
    files: ["src/lib/roadside/write.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        NO_DIRECT_ESCROW_WRITE,
        NO_DIRECT_NOTIFICATION_WRITE,
        NO_DIRECT_INSURANCE_WRITE,
        NO_DIRECT_COMPLIANCE_WRITE,
        NO_DIRECT_COMPLIANCE_ALERT_WRITE,
        NO_DIRECT_CLAIM_WRITE,
        NO_BARE_TABLE,
        HANDLE_SUBMIT_NEEDS_ON_INVALID,
        NO_DIRECT_AGENT_ACTION_WRITE,
        NO_DIRECT_ATTENTION_ITEM_WRITE,
        NO_LEGACY_DUNNING_OUTCOME_LITERAL,
        NO_DIRECT_ACCIDENT_WRITE,
        NO_DIRECT_WORK_ORDER_WRITE,
        NO_DIRECT_FUEL_WRITE,
        NO_DIRECT_IFTA_WRITE,
        NO_DIRECT_DRUG_ALCOHOL_WRITE,
      ],
    },
  },
  // The sanctioned WorkOrder writer (FLT-2′, Wave D). Owns the order row
  // lock, the server-derived total and the transition table. Exempts ONLY the
  // work-order-write ban; every other guard stays on here.
  {
    files: ["src/lib/maintenance/write.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        NO_DIRECT_ESCROW_WRITE,
        NO_DIRECT_NOTIFICATION_WRITE,
        NO_DIRECT_INSURANCE_WRITE,
        NO_DIRECT_COMPLIANCE_WRITE,
        NO_DIRECT_COMPLIANCE_ALERT_WRITE,
        NO_DIRECT_CLAIM_WRITE,
        NO_BARE_TABLE,
        HANDLE_SUBMIT_NEEDS_ON_INVALID,
        NO_DIRECT_AGENT_ACTION_WRITE,
        NO_DIRECT_ATTENTION_ITEM_WRITE,
        NO_LEGACY_DUNNING_OUTCOME_LITERAL,
        NO_DIRECT_ROADSIDE_WRITE,
        NO_DIRECT_ACCIDENT_WRITE,
        NO_DIRECT_FUEL_WRITE,
        NO_DIRECT_IFTA_WRITE,
        NO_DIRECT_DRUG_ALCOHOL_WRITE,
      ],
    },
  },
  // The sanctioned FuelTransaction writer (Wave D fuel ledger). Exempts ONLY
  // the fuel-write ban; every other guard stays on here.
  {
    files: ["src/lib/fuel/write.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        NO_DIRECT_IFTA_WRITE,
        NO_DIRECT_ESCROW_WRITE,
        NO_DIRECT_NOTIFICATION_WRITE,
        NO_DIRECT_INSURANCE_WRITE,
        NO_DIRECT_DRUG_ALCOHOL_WRITE,
        NO_DIRECT_COMPLIANCE_WRITE,
        NO_DIRECT_COMPLIANCE_ALERT_WRITE,
        NO_DIRECT_CLAIM_WRITE,
        NO_BARE_TABLE,
        HANDLE_SUBMIT_NEEDS_ON_INVALID,
        NO_DIRECT_AGENT_ACTION_WRITE,
        NO_DIRECT_ATTENTION_ITEM_WRITE,
        NO_LEGACY_DUNNING_OUTCOME_LITERAL,
        NO_DIRECT_ROADSIDE_WRITE,
        NO_DIRECT_ACCIDENT_WRITE,
        NO_DIRECT_WORK_ORDER_WRITE,
      ],
    },
  },
  // The sanctioned IftaMileageEntry writer (Wave D IFTA worksheet). Exempts
  // ONLY the ifta-write ban; every other guard stays on here.
  {
    files: ["src/lib/ifta/write.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        NO_DIRECT_FUEL_WRITE,
        NO_DIRECT_ESCROW_WRITE,
        NO_DIRECT_NOTIFICATION_WRITE,
        NO_DIRECT_INSURANCE_WRITE,
        NO_DIRECT_DRUG_ALCOHOL_WRITE,
        NO_DIRECT_COMPLIANCE_WRITE,
        NO_DIRECT_COMPLIANCE_ALERT_WRITE,
        NO_DIRECT_CLAIM_WRITE,
        NO_BARE_TABLE,
        HANDLE_SUBMIT_NEEDS_ON_INVALID,
        NO_DIRECT_AGENT_ACTION_WRITE,
        NO_DIRECT_ATTENTION_ITEM_WRITE,
        NO_LEGACY_DUNNING_OUTCOME_LITERAL,
        NO_DIRECT_ROADSIDE_WRITE,
        NO_DIRECT_ACCIDENT_WRITE,
        NO_DIRECT_WORK_ORDER_WRITE,
      ],
    },
  },
  {
    files: ["src/lib/drug-alcohol/write.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        NO_DIRECT_ESCROW_WRITE,
        NO_DIRECT_NOTIFICATION_WRITE,
        NO_DIRECT_INSURANCE_WRITE,
        NO_DIRECT_COMPLIANCE_WRITE,
        NO_DIRECT_FUEL_WRITE,
        NO_DIRECT_IFTA_WRITE,
        NO_DIRECT_COMPLIANCE_ALERT_WRITE,
        NO_DIRECT_CLAIM_WRITE,
        NO_BARE_TABLE,
        HANDLE_SUBMIT_NEEDS_ON_INVALID,
        NO_DIRECT_AGENT_ACTION_WRITE,
        NO_DIRECT_ATTENTION_ITEM_WRITE,
        NO_LEGACY_DUNNING_OUTCOME_LITERAL,
        NO_DIRECT_ROADSIDE_WRITE,
        NO_DIRECT_ACCIDENT_WRITE,
        NO_DIRECT_WORK_ORDER_WRITE,
      ],
    },
  },
  {
    files: ["src/lib/insurance/write.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        NO_DIRECT_ESCROW_WRITE,
        NO_DIRECT_NOTIFICATION_WRITE,
        NO_DIRECT_DRUG_ALCOHOL_WRITE,
        NO_DIRECT_COMPLIANCE_WRITE,
        NO_DIRECT_FUEL_WRITE,
        NO_DIRECT_IFTA_WRITE,
        NO_DIRECT_COMPLIANCE_ALERT_WRITE,
        NO_DIRECT_CLAIM_WRITE,
        NO_BARE_TABLE,
        HANDLE_SUBMIT_NEEDS_ON_INVALID,
        NO_DIRECT_AGENT_ACTION_WRITE,
        NO_DIRECT_ATTENTION_ITEM_WRITE,
        NO_LEGACY_DUNNING_OUTCOME_LITERAL,
        NO_DIRECT_ROADSIDE_WRITE,
        NO_DIRECT_ACCIDENT_WRITE,
        NO_DIRECT_WORK_ORDER_WRITE,
      ],
    },
  },
  {
    files: ["src/lib/notifications/write.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        NO_DIRECT_ESCROW_WRITE,
        NO_DIRECT_INSURANCE_WRITE,
        NO_DIRECT_DRUG_ALCOHOL_WRITE,
        NO_DIRECT_COMPLIANCE_WRITE,
        NO_DIRECT_FUEL_WRITE,
        NO_DIRECT_IFTA_WRITE,
        NO_DIRECT_COMPLIANCE_ALERT_WRITE,
        NO_DIRECT_CLAIM_WRITE,
        NO_BARE_TABLE,
        HANDLE_SUBMIT_NEEDS_ON_INVALID,
        NO_DIRECT_AGENT_ACTION_WRITE,
        NO_DIRECT_ATTENTION_ITEM_WRITE,
        NO_LEGACY_DUNNING_OUTCOME_LITERAL,
        NO_DIRECT_ROADSIDE_WRITE,
        NO_DIRECT_ACCIDENT_WRITE,
        NO_DIRECT_WORK_ORDER_WRITE,
      ],
    },
  },
  {
    files: ["src/lib/escrow/write.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        NO_DIRECT_NOTIFICATION_WRITE,
        NO_DIRECT_INSURANCE_WRITE,
        NO_DIRECT_DRUG_ALCOHOL_WRITE,
        NO_DIRECT_COMPLIANCE_WRITE,
        NO_DIRECT_FUEL_WRITE,
        NO_DIRECT_IFTA_WRITE,
        NO_DIRECT_COMPLIANCE_ALERT_WRITE,
        NO_DIRECT_CLAIM_WRITE,
        NO_BARE_TABLE,
        HANDLE_SUBMIT_NEEDS_ON_INVALID,
        NO_DIRECT_AGENT_ACTION_WRITE,
        NO_DIRECT_ATTENTION_ITEM_WRITE,
        NO_LEGACY_DUNNING_OUTCOME_LITERAL,
        NO_DIRECT_ROADSIDE_WRITE,
        NO_DIRECT_ACCIDENT_WRITE,
        NO_DIRECT_WORK_ORDER_WRITE,
      ],
    },
  },
  // The sanctioned Accident writer (SAF-6, ARCH-SPEC-tree3 §4.7). It owns
  // every Accident aggregate mutation and the row-lock/version discipline.
  // Exempts ONLY the accident-write ban; every other guard stays active.
  {
    files: ["src/lib/accidents/write.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        NO_DIRECT_ESCROW_WRITE,
        NO_DIRECT_NOTIFICATION_WRITE,
        NO_DIRECT_INSURANCE_WRITE,
        NO_DIRECT_COMPLIANCE_WRITE,
        NO_DIRECT_COMPLIANCE_ALERT_WRITE,
        NO_DIRECT_CLAIM_WRITE,
        NO_BARE_TABLE,
        HANDLE_SUBMIT_NEEDS_ON_INVALID,
        NO_DIRECT_AGENT_ACTION_WRITE,
        NO_DIRECT_ATTENTION_ITEM_WRITE,
        NO_LEGACY_DUNNING_OUTCOME_LITERAL,
        NO_DIRECT_ROADSIDE_WRITE,
        NO_NON_APPEND_ACCIDENT_REPORT_WRITE,
        NO_DIRECT_WORK_ORDER_WRITE,
        NO_DIRECT_FUEL_WRITE,
        NO_DIRECT_IFTA_WRITE,
        NO_DIRECT_DRUG_ALCOHOL_WRITE,
      ],
    },
  },
  // AgentAction-writer allowlist (Phase 1 closed set — see the selector
  // comment above). Every file below was found writing
  // `tx.agentAction.create/createMany/update/updateMany/upsert/delete/deleteMany`
  // by grepping the tree on 2026-08-04; none write via `prisma.agentAction.*`
  // directly today (all go through a transaction client). Adding a file here
  // is the deliberate, reviewed act the guard exists to force — do not add
  // one without also naming its projection strategy in the PR description.
  {
    files: [
      // Phase 2C (SLICE COMPLETE) — rows 27/28. Both now dual-write the
      // projection through src/lib/needs-attention/project.ts, riding the same
      // tx as their (now per-id, not batch) guarded updateMany loop — per-id
      // so the retire's id set is EXACTLY the ids this call actually flipped,
      // never the full requested/matched set (a batch updateMany only returns
      // a count, and retiring an id that lost a concurrent race would be a
      // real source/projection drift, the Phase 2 hard gate).
      "src/app/api/agent-actions/bulk-dismiss/route.ts",
      "src/app/api/recon-agent/noise/route.ts",
      // Phase 2A (SLICE COMPLETE). Both files now dual-write the projection in
      // the SAME tenant transaction as the AgentAction write, through
      // src/lib/needs-attention/project.ts. Projection strategy, per
      // docs/phase0/PROJECTION_STRATEGY_BRIEF.md rows 22-26:
      //   decide.ts — dismiss (retire → Dismissed), stale-content 409 (retire →
      //     Expired, outcome "stale"), acknowledge (retire → Resolved, verified
      //     in-tx by the live re-check, so outcomeVerifiedAt is set);
      //   run.ts — expireStaleCards (retire → Expired over the SET of ids the
      //     guarded flips actually won), proposeCards (create, INSIDE the
      //     existing SAVEPOINT so a P2002 rolls source and projection back
      //     together — brief rule 4).
      "src/lib/verify-agent/decide.ts",
      "src/lib/verify-agent/run.ts",
      // Phase 2C (SLICE COMPLETE). Same discipline as 2A, per
      // docs/phase0/PROJECTION_STRATEGY_BRIEF.md rows 14-19, 21, 27-28:
      //   decide.ts — flipGuarded's 5 callers all ride decideReconAction's ONE
      //     tx (which also holds markPaidTx + consumeEvidence for approve):
      //     dismiss (retire → Dismissed), acknowledge (retire → Resolved,
      //     outcome "no_change" — §9's payment-reconciliation vocabulary, not
      //     verify's "acknowledged"), the two stale-content expiries (retire →
      //     Expired, outcome "stale"), and approve's own explicit
      //     projectAttentionRetires call AFTER the money write / reference
      //     enrichment (outcome "booked_exact_amount" or "reference_saved",
      //     outcomeRef = financialsId, outcomeVerifiedAt = now — commit is
      //     verification, same discipline as verify's acknowledge);
      //   run.ts — expireStaleCards (retire, batched, no network I/O in the
      //     tx), proposeCards (create, INSIDE the existing SAVEPOINT);
      //   gmail-message-intake.ts — no direct AgentAction write; review
      //     surfacing lives in gmail-review-surface.ts.
      "src/lib/recon-agent/decide.ts",
      "src/lib/recon-agent/run.ts",
      // Connected Gmail API zero-yield review surfacing.
      // surfaceNeedsReview's create — savepoint-wrapped, projection insert
      // INSIDE the savepoint (brief rule 4) — moved here verbatim; its
      // strategy is unchanged from row 19.
      "src/lib/recon-agent/gmail-review-surface.ts",
      // Phase 2C extraction (same LOC-pin reason). expireRefetchedNoiseCards'
      // per-card retire rides that card's OWN small withOrg tx (never widened
      // across the R2 fetch/MIME parse between cards — brief row 14);
      // expireNoiseCards batches its retire after the loop (no network I/O in
      // its tx — brief row 15).
      "src/lib/recon-agent/noise-cleanup.ts",
      // D3 (strategy C — NOT projected, no touch of any kind). writeSuggestion
      // writes ONLY `payload` (the aiSuggestion block); no `status` key, so
      // there is nothing for the projection to learn. The recon handlers
      // (needs-attention/handlers/recon.ts) explicitly exclude this block from
      // their declared fingerprintInputs — proven by recon.test.ts's headline
      // suggestion-invariance case.
      "src/lib/recon-agent/llm-adjudicate.ts",
      // Row 21 — surfaceExhaustedMessage's create, savepoint-wrapped, shares
      // its tx with the gmailReconIngestion terminal write. entityType
      // "GmailMessage" (vs. an archived "Document") is a sweep-visibility
      // difference only — projection identity keys on AgentAction.id (brief
      // rule 5), never (entityType, entityId).
      "src/lib/gmail/recon-bridge.ts",
      // ── Phase 2B (SLICE COMPLETE). Every AR file below now dual-writes the
      // projection in the SAME tenant transaction as its AgentAction write,
      // through src/lib/needs-attention/project.ts. Projection strategy, per
      // docs/phase0/PROJECTION_STRATEGY_BRIEF.md rows 1-13:
      //   reply-approve.ts — writePause's leftover supersede (row 12, D1:
      //     RESTRUCTURED from a predicate updateMany to select-ids + per-row
      //     guarded flips, then retire → Expired over the ids it WON). This is
      //     the brief's one COLLATERAL retire (rule 6): it fires inside the tx
      //     that approves a DIFFERENT row.
      //   execute.ts — the send claim (row 4, update → Processing; §7 maps
      //     Sending → Processing).
      //   dismiss.ts — dismissAction (row 5, retire → Dismissed; moved out of
      //     execute.ts in 4A for the LOC ratchet, with the orchestrator's
      //     retireProjection seam).
      //   inbound.ts — ingestInboundReply (row 13, create) in the SAME tx as
      //     the BrokerReply create; attribution channel "agent" (inbound
      //     webhook only — no decide/Telegram surface reaches it).
      //   run.ts — the propose loop (row 3, create). Its age/old-grain expiry
      //     (rows 1-2, D1) moved to proposal-hygiene.ts with the restructure.
      "src/lib/ar-agent/reply-approve.ts",
      "src/lib/ar-agent/execute.ts",
      "src/lib/ar-agent/dismiss.ts",
      "src/lib/ar-agent/inbound.ts",
      "src/lib/ar-agent/run.ts",
      // R2 fix. Each writes `tx.agentAction.updateMany` as part of the
      // claim → send → finalize sequence. Projection strategy (Phase 2B):
      //   finalize.ts — the terminal flip (row 8) is DECISION D2: it branches
      //     on the DunningEvent outcome written in that same tx. `unknown` →
      //     projectAttentionBlocked (state Blocked + executionState Unknown,
      //     row KEPT open — plan line 633, never success); every other outcome
      //     → retire → Resolved with outcomeCode = the outcome and outcomeRef =
      //     sendAttemptId ?? the pinned sendId. The branch itself is the pure,
      //     exhaustive attention-outcome.ts.
      //   send-dispatch.ts — STRATEGY C, deliberately untouched: both writes
      //     set `sendLeaseExpiresAt` only and `status` appears solely in the
      //     WHERE, so no source state changes and the projection has nothing to
      //     learn (brief rows 9-10; re-verified this pass).
      //   decide.ts — the reply claim flip (row 6, retire → Resolved; the
      //     ArFollowUp effect commits in the same tx, so commit IS the
      //     verification) and the edit persist (row 7 = DECISION D4: an upsert,
      //     because §7 maps Edited → Open and the row stays in the queue; the
      //     version bump falls out of the prose hash in handlers/ar.ts).
      "src/lib/ar-agent/finalize.ts",
      "src/lib/ar-agent/send-dispatch.ts",
      "src/lib/ar-agent/decide.ts",
      // The stale-content expiry, lifted verbatim out of run.ts to pay for the
      // ladder rewrite's LOC — and, as of Phase 2B, ALSO the age/old-grain
      // expiry (brief rows 1-2), which D1 restructured into the same per-row
      // guarded loop this file already used. Projection strategy: retire →
      // Expired (outcome "stale") over the SET of ids each pass actually won;
      // a lost race (count === 0) is deliberately absent, because the winner
      // owns that row's projection. See its RACE RECONCILIATION comment for why
      // the flips are per-row and not a batch.
      "src/lib/ar-agent/proposal-hygiene.ts",
    ],
    rules: {
      // Exempts ONLY the AgentAction-write ban. The other guards stay on.
      // Deliberately NOT carrying NO_RAW_DUNNING_OUTCOME_COMPARE: this list
      // includes recon-agent/run.ts, whose `result.outcome === "amount-mismatch"`
      // is a legitimate, unrelated union.
      "no-restricted-syntax": [
        "error",
        NO_DIRECT_ESCROW_WRITE,
        NO_DIRECT_NOTIFICATION_WRITE,
        NO_DIRECT_INSURANCE_WRITE,
        NO_DIRECT_COMPLIANCE_WRITE,
        NO_DIRECT_COMPLIANCE_ALERT_WRITE,
        NO_DIRECT_CLAIM_WRITE,
        NO_BARE_TABLE,
        HANDLE_SUBMIT_NEEDS_ON_INVALID,
        NO_DIRECT_ATTENTION_ITEM_WRITE,
        NO_LEGACY_DUNNING_OUTCOME_LITERAL,
        NO_DIRECT_ROADSIDE_WRITE,
        NO_DIRECT_ACCIDENT_WRITE,
        NO_DIRECT_WORK_ORDER_WRITE,
        NO_DIRECT_FUEL_WRITE,
        NO_DIRECT_IFTA_WRITE,
        NO_DIRECT_DRUG_ALCOHOL_WRITE,
      ],
    },
  },
  // AR modules that are ALSO AgentAction writers: everything block 3 grants,
  // PLUS the strict no-raw-outcome-compare. Listed after block 3 so this wins
  // (flat config: last match per file).
  {
    files: [
      "src/lib/ar-agent/execute.ts",
      "src/lib/ar-agent/dismiss.ts",
      "src/lib/ar-agent/run.ts",
      "src/lib/ar-agent/finalize.ts",
      "src/lib/ar-agent/send-dispatch.ts",
      "src/lib/ar-agent/decide.ts",
      "src/lib/ar-agent/reply-approve.ts",
      "src/lib/ar-agent/inbound.ts",
    ],
    rules: {
      "no-restricted-syntax": [
        "error",
        NO_DIRECT_ESCROW_WRITE,
        NO_DIRECT_NOTIFICATION_WRITE,
        NO_DIRECT_INSURANCE_WRITE,
        NO_DIRECT_COMPLIANCE_WRITE,
        NO_DIRECT_COMPLIANCE_ALERT_WRITE,
        NO_DIRECT_CLAIM_WRITE,
        NO_BARE_TABLE,
        HANDLE_SUBMIT_NEEDS_ON_INVALID,
        NO_DIRECT_ATTENTION_ITEM_WRITE,
        NO_LEGACY_DUNNING_OUTCOME_LITERAL,
        NO_RAW_DUNNING_OUTCOME_COMPARE,
        NO_DIRECT_ROADSIDE_WRITE,
        NO_DIRECT_ACCIDENT_WRITE,
        NO_DIRECT_WORK_ORDER_WRITE,
        NO_DIRECT_FUEL_WRITE,
        NO_DIRECT_IFTA_WRITE,
        NO_DIRECT_DRUG_ALCOHOL_WRITE,
      ],
    },
  },
  // AR outcome CONSUMERS that are not AgentAction writers. These are the sites
  // the C-17 failure actually happened at — a duplicated single-value filter in
  // a file nobody thought of as part of the ladder.
  {
    files: [
      "src/lib/ar-agent/propose.ts",
      "src/lib/ar-agent/send-authorization.ts",
      // The lost-race evidence repair (the ONE copy of the cross-row UPDATE that
      // stamps `accepted`) and the Processing-orphan closer (filters
      // outcome:"unknown"). Both read the vocabulary and neither writes
      // AgentAction, so they belong on the strict side of the C-17 guard.
      "src/lib/ar-agent/lost-race-repair.ts",
      "src/lib/ar-agent/attempt-orphans.ts",
      "src/lib/mcp/tools/chase-list.ts",
      "src/lib/mcp/broker-dossier-shape.ts",
      "src/lib/telegram/agent-callbacks.ts",
      "src/app/agents/agent-inbox-cards.tsx",
      "src/components/billing-columns.tsx",
    ],
    rules: {
      "no-restricted-syntax": [
        "error",
        NO_DIRECT_ESCROW_WRITE,
        NO_DIRECT_NOTIFICATION_WRITE,
        NO_DIRECT_INSURANCE_WRITE,
        NO_DIRECT_COMPLIANCE_WRITE,
        NO_DIRECT_COMPLIANCE_ALERT_WRITE,
        NO_DIRECT_CLAIM_WRITE,
        NO_BARE_TABLE,
        HANDLE_SUBMIT_NEEDS_ON_INVALID,
        NO_DIRECT_AGENT_ACTION_WRITE,
        NO_DIRECT_ATTENTION_ITEM_WRITE,
        NO_LEGACY_DUNNING_OUTCOME_LITERAL,
        NO_RAW_DUNNING_OUTCOME_COMPARE,
        NO_DIRECT_ROADSIDE_WRITE,
        NO_DIRECT_ACCIDENT_WRITE,
        NO_DIRECT_WORK_ORDER_WRITE,
        NO_DIRECT_FUEL_WRITE,
        NO_DIRECT_IFTA_WRITE,
        NO_DIRECT_DRUG_ALCOHOL_WRITE,
      ],
    },
  },
  // The vocabulary's own home and its tests. outcome.ts DEFINES the values, so
  // it necessarily writes them as literals; the AR tests must be able to assert
  // on exact outcome strings (a test that could not name the value it expects
  // would be asserting nothing).
  {
    files: [
      "src/lib/ar-agent/outcome.ts",
      "src/lib/ar-agent/*.test.ts",
      "src/lib/mcp/tools/chase-list.test.ts",
    ],
    rules: {
      "no-restricted-syntax": [
        "error",
        NO_DIRECT_ESCROW_WRITE,
        NO_DIRECT_NOTIFICATION_WRITE,
        NO_DIRECT_INSURANCE_WRITE,
        NO_DIRECT_COMPLIANCE_WRITE,
        NO_DIRECT_COMPLIANCE_ALERT_WRITE,
        NO_DIRECT_CLAIM_WRITE,
        NO_BARE_TABLE,
        HANDLE_SUBMIT_NEEDS_ON_INVALID,
        NO_DIRECT_AGENT_ACTION_WRITE,
        NO_DIRECT_ATTENTION_ITEM_WRITE,
        NO_DIRECT_ROADSIDE_WRITE,
        NO_DIRECT_ACCIDENT_WRITE,
        NO_DIRECT_WORK_ORDER_WRITE,
        NO_DIRECT_FUEL_WRITE,
        NO_DIRECT_IFTA_WRITE,
        NO_DIRECT_DRUG_ALCOHOL_WRITE,
      ],
    },
  },
  // The sanctioned Claim/ClaimDamageLink/ClaimCost writers (SAF-4a, spec
  // §4.7): claim.ts owns claim.create/update (incl. the version bump the
  // other two call through bumpClaimVersion), claim-evidence.ts owns
  // claimDamageLink.*, claim-costs.ts owns claimCost.*. `*.db.test.ts`
  // fixtures seed rows directly to prove DATABASE behaviour (RLS, CHECKs,
  // RESTRICT) independent of the writers — the compliance db-fixture
  // precedent. Exempts ONLY the claim-write ban; every other guard stays on.
  {
    files: [
      "src/lib/claims/claim.ts",
      "src/lib/claims/claim-evidence.ts",
      "src/lib/claims/claim-costs.ts",
      "**/*.db.test.ts",
      // Test-only teardown of demo/smoke rows (spec §4.2, R1-F9): children
      // first because the claim FKs RESTRICT Load/Vehicle/LoadInspection.
      // scripts/ is outside src/** and outside the single-writer scan by path.
      "scripts/seed-tma-demo.mjs",
      "scripts/seed-smoke-p1.mjs",
    ],
    rules: {
      "no-restricted-syntax": [
        "error",
        NO_DIRECT_ESCROW_WRITE,
        NO_DIRECT_NOTIFICATION_WRITE,
        NO_DIRECT_INSURANCE_WRITE,
        NO_DIRECT_COMPLIANCE_WRITE,
        NO_DIRECT_COMPLIANCE_ALERT_WRITE,
        NO_BARE_TABLE,
        HANDLE_SUBMIT_NEEDS_ON_INVALID,
        NO_DIRECT_AGENT_ACTION_WRITE,
        NO_DIRECT_ATTENTION_ITEM_WRITE,
        NO_LEGACY_DUNNING_OUTCOME_LITERAL,
        NO_DIRECT_ROADSIDE_WRITE,
        NO_DIRECT_ACCIDENT_WRITE,
        NO_DIRECT_WORK_ORDER_WRITE,
        NO_DIRECT_FUEL_WRITE,
        NO_DIRECT_IFTA_WRITE,
        NO_DIRECT_DRUG_ALCOHOL_WRITE,
      ],
    },
  },
  // The sanctioned NeedsAttentionItem writers. Listed LAST so they win under
  // flat config's last-match-per-file rule. Deliberately named files, not a
  // directory: the backfill/repair script routes its writes through
  // project.ts rather than earning its own exemption, so the PROJECTION keeps
  // exactly one place that knows the §7 mapping and the version rule.
  {
    files: ["src/lib/needs-attention/project.ts"],
    rules: {
      // Exempts ONLY the NeedsAttentionItem-write ban. The others stay on.
      "no-restricted-syntax": [
        "error",
        NO_DIRECT_ESCROW_WRITE,
        NO_DIRECT_NOTIFICATION_WRITE,
        NO_DIRECT_INSURANCE_WRITE,
        NO_DIRECT_COMPLIANCE_WRITE,
        NO_DIRECT_COMPLIANCE_ALERT_WRITE,
        NO_DIRECT_CLAIM_WRITE,
        NO_BARE_TABLE,
        HANDLE_SUBMIT_NEEDS_ON_INVALID,
        NO_DIRECT_AGENT_ACTION_WRITE,
        NO_LEGACY_DUNNING_OUTCOME_LITERAL,
        NO_DIRECT_ROADSIDE_WRITE,
        NO_DIRECT_ACCIDENT_WRITE,
        NO_DIRECT_WORK_ORDER_WRITE,
        NO_DIRECT_FUEL_WRITE,
        NO_DIRECT_IFTA_WRITE,
        NO_DIRECT_DRUG_ALCOHOL_WRITE,
      ],
    },
  },
  // The DECISION-LIFECYCLE writer (Phase 4), and the second and last one.
  //
  // WHY IT CANNOT ROUTE THROUGH project.ts, stated rather than assumed:
  // `projectAttentionUpserts`/`projectAttentionRetires` derive every field they
  // write FROM A SOURCE ROW — fingerprint, version, priority, kind, credential
  // attribution. `claimItemForDecision` and `settleAttentionItem` write none of
  // those. They move `state`/`executionState`/`outcome*` for a decision the
  // source has not (and may never) reflect, and both are conditional
  // `updateMany`s whose affected-row count IS the concurrency control (§10.4
  // step 6's CAS, and the settle guarded on the row still being the
  // `Processing` one this command claimed). Pushing them into project.ts would
  // mean giving the projection writer a second, source-less mode — the exact
  // "one function, two contracts" shape that makes a §7 mapping bug possible.
  //
  // WHAT REPLACES THE LINT HERE: these are the ONLY two item writes in the
  // decision path (`reconcile-command.ts` calls `settleAttentionItem`, it does
  // not roll its own), neither touches a source-derived column, and each is
  // exercised through `execute-command*.test.ts`'s failure-injection matrix.
  // Adding a THIRD file to this override is the reviewed act the guard exists
  // to force.
  {
    files: ["src/lib/needs-attention/command-store.ts"],
    rules: {
      // Exempts ONLY the NeedsAttentionItem-write ban. The others stay on.
      "no-restricted-syntax": [
        "error",
        NO_DIRECT_ESCROW_WRITE,
        NO_DIRECT_NOTIFICATION_WRITE,
        NO_DIRECT_INSURANCE_WRITE,
        NO_DIRECT_COMPLIANCE_WRITE,
        NO_DIRECT_COMPLIANCE_ALERT_WRITE,
        NO_DIRECT_CLAIM_WRITE,
        NO_BARE_TABLE,
        HANDLE_SUBMIT_NEEDS_ON_INVALID,
        NO_DIRECT_AGENT_ACTION_WRITE,
        NO_LEGACY_DUNNING_OUTCOME_LITERAL,
        NO_DIRECT_ROADSIDE_WRITE,
        NO_DIRECT_ACCIDENT_WRITE,
        NO_DIRECT_WORK_ORDER_WRITE,
        NO_DIRECT_FUEL_WRITE,
        NO_DIRECT_IFTA_WRITE,
        NO_DIRECT_DRUG_ALCOHOL_WRITE,
      ],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Gitignored local build artifact from the audit tooling. Flat config does
    // NOT read .gitignore, so without this `npm run lint` (which lints ".")
    // aborts on generated output and the repository's own validation ritual
    // cannot pass.
    ".audit-build/**",
    // Local Claude/Codex worktrees are independent checkouts. Linting them
    // from this branch crosses ownership boundaries, duplicates the entire
    // repository, and can make a TMS-only gate fail on separate mobile work.
    ".claude/worktrees/**",
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "apps/mobile/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;
