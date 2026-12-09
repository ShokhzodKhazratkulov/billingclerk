import { randomUUID } from "node:crypto";
import { normalizePayerName } from "@/lib/recon-agent/normalize";
import { planPayerFamilySeed } from "@/lib/recon-agent/payer-alias-resolve";

/**
 * Run-scoped ids + the derived Ready-Logistics seed-row expectation for
 * `payer-alias-store.db.test.ts` — split out to stay under the 600-LOC
 * ceiling (docs/ENGINEERING_STANDARDS.md "Limits"), same pattern as
 * `src/lib/inbox/spine-schema.db.fixture.ts`: assertions stay in the test,
 * plumbing lives here.
 */
export const RUN = `f3pa${Date.now()}${randomUUID().slice(0, 6).replace(/-/g, "")}`.toLowerCase();
export const ORG_A = `org-${RUN}-a`;
export const ORG_B = `org-${RUN}-b`;
export const ORG_C = `org-${RUN}-c`;
export const ORG_D = `org-${RUN}-d`;
export const CUST_A = `cust-${RUN}-a`;
export const CUST_B = `cust-${RUN}-b`;
export const CUST_C = `cust-${RUN}-c`;
export const CUST_D = `cust-${RUN}-d`;
export const CUST_E = `cust-${RUN}-e`;
export const CUST_F = `cust-${RUN}-f`;
export const CUST_DELETE = `cust-${RUN}-delete`;
export const CUST_SEED_READY = `cust-${RUN}-seed-ready`;
export const CUST_SEED_MANHEIM = `cust-${RUN}-seed-manheim`;
export const CUST_LATE_READY = `cust-${RUN}-late-ready`;
export const CUST_LATE_MANHEIM = `cust-${RUN}-late-manheim`;
export const CUST_DECIDE_READY = `cust-${RUN}-decide-ready`;
export const CUST_DECIDE_MANHEIM = `cust-${RUN}-decide-manheim`;
export const LOAD_DECIDE = `load-${RUN}-decide`;
export const FIN_DECIDE = `fin-${RUN}-decide`;
export const DECIDE_REF = "88776655";
export const KEY = `TREXPRESS${RUN.toUpperCase()}`;
export const DIRECT_KEY = `DIRECTWINNER${RUN.toUpperCase()}`;
export const CONCURRENT_DIRECT_NAME = `Concurrent Direct ${RUN}`;
export const CONCURRENT_DIRECT_KEY = normalizePayerName(CONCURRENT_DIRECT_NAME);

/**
 * Both `seedPayerAliasesInTx` calls in the test run against an org whose ONLY customer is
 * a direct "Ready Logistics LLC" match — i.e. exactly the scenario planPayerFamilySeed sees
 * when READYLOGISTICS is the sole resolved name key. Deriving the expected row count FROM
 * planPayerFamilySeed (the seed's own algorithm) against PAYER_FAMILIES keeps this assertion
 * truthful as families grow members (stale before this fix: PR #383 added MANHEIMUS to the
 * Cox family and SYNGINTECHNOLOG to the Syngin family, silently changing the row count a
 * hardcoded `4` never caught).
 */
export const SOLO_READY_LOGISTICS_SEED_ROW_COUNT = planPayerFamilySeed(
  new Map([["READYLOGISTICS", "solo-ready-logistics-probe"]])
).rows.length;
