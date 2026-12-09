# Payer aliases — deploy order (recall fix F3)

One page, because getting the ORDER wrong is the only way this change can hurt.

## What changed

Payer-name aliases moved out of a code constant (`PAYER_FAMILIES` in
`src/lib/recon-agent/normalize.ts`, consulted at match time by the now-deleted
`expandPayerFamilies`) and into the tenant table `CustomerPayerAlias`. Aliases are pinned to
`customerId`, so a customer rename can no longer unhook one — that was D-2026-0711-1.

The consequence for deployment: **the matcher no longer synthesizes aliases from the
constant.** It consults the family list only to verify that a stored `seed` row is still
unambiguous in the live Customer namespace. An empty alias table means no aliases at all.
Until the seed runs, all eight families stop resolving —
Syngin alone accounted for ~250 remittance lines in the 2026-08-03 audit — and those payments
go payer-unresolved, which is exactly the wave (and the stale-card 409s) this fix exists to end.

## The order

```
1. npx prisma migrate deploy                    # 20260808222649_customer_payer_alias
2. npm run seed:payer-aliases                   # DRY RUN — prints the plan per org
3. npm run seed:payer-aliases -- --write        # writes; record the counts (below)
4. promote the build carrying the matcher change
```

Steps 1–3 are safe to run against the live database while the OLD build is serving: the table
is additive and nothing reads it until the new build is promoted.

The write seed takes a PostgreSQL `SHARE` lock on `Customer` before its definitive snapshot.
If an old-build customer create/rename/delete is already running, the seed waits and replans
from that committed namespace; if the seed wins, customer writes wait until its short alias
transaction commits. This prevents deployment overlap from creating a seed alias that a new
direct customer name already outranks.

The same guard remains active after deployment. If an org was seeded with Ready Logistics and
later adds a distinct Manheim customer, the stored COX-family seed rows are ignored at runtime
until the family is unambiguous again or an operator explicitly links that payer key. The raw
seed row remains for rename durability; the human link atomically replaces a dormant seed row,
so the unique index cannot trap the operator in an unresolvable conflict.

`PaymentEvidence.customerId` is only the payer resolution observed at intake. Sweeps, AI
candidate validation, and approve-time live re-derivation all resolve the preserved payer label
again; approve also holds the Customer namespace lock through the decision transaction. An
evidence row created before the second family customer therefore cannot carry the old seed
answer past the runtime guard or into a booking.

For Vercel production, this order is executable rather than manual:
`scripts/migrate-deploy.mjs` runs steps 1–3 inside the production build and exits non-zero on
any migration, dry-run, or write failure. Vercel therefore keeps the previous deployment live
unless the alias rows exist before promotion. Local/CI builds still skip this deploy-only seed;
the commands above remain the manual recovery path.

## What to record from step 3

The script prints, per org, one line per alias and one line per refusal. Capture all of it —
the refusals are the interesting half:

```
[<orgId>] customers=9 planned=10 created=10 exists=0 conflicts=0 skippedFamilies=2
[<orgId>]   created  ACVAUCTIONS → ACV Transportation LLC (cf3-acv)
...
[<orgId>] skipped family [COXAUTOMOTIVE, COXAUTO, COX, READYLOGISTICS, MANHEIM] — 2 different
          customers match (cf3-ready, cf3-manheim) — a human must decide
[<orgId>] skipped family [BEACONSHIPPINGLOGISTICS, BEACONSHIPPINGLOGITICS] — no member is a
          customer of this org (nothing to alias to)
```

A family that resolves to **zero** customers has nothing to alias to. A family that resolves to
**two or more** cannot say which one is the payer, so the seed refuses rather than guessing —
same discipline the runtime keeps (one stored row per key plus live family revalidation for
seed provenance). Every skip is a payer whose remittances will keep landing as
ambiguous cards until a human links them; that is correct, not a bug, but it is worth knowing
before the queue fills.

A non-zero `conflicts=` means a payer key the constant wants is **already mapped to a
different customer** — an operator taught it on a card before the seed ran. The human-taught
row wins and is never overwritten; the conflict line names the incumbent
(`— key already maps to <customerId>; not changed`). Read each one and decide which mapping is
right: if the operator's link is correct, nothing to do; if the constant is, unlink the taught
alias (follow-up UI) and re-run the seed. Conflicts do **not** fail the run or change the exit
code.

## If the order slips

Run step 3 again. It is **idempotent**: a repeat reports `created=0 exists=N` and writes
nothing new (`src/lib/recon-agent/seed-payer-aliases.test.ts` pins this; a live re-run on the
local database measured `created=0 exists=10`). Nothing about the seed is one-shot, so the
recovery for "promoted first, seeded second" is simply to seed, then run the recon agent —
the sweep re-derives every open evidence row against the alias table on each pass.

New tenants added later need the seed run for them too (`--org=<id>` scopes it to one).

## Runtime privileges

The migration deliberately carries no `GRANT` (an explicit grant breaks `prisma migrate dev`'s
shadow database, which has no `rls_app` role). Production's runtime role picks the table up
through `ALTER DEFAULT PRIVILEGES`. If alias reads ever return zero rows in production while
the table plainly has rows, check that first — it is the failure mode with no error message.

## After the seed: the human half

Three payers in the current book cannot be reached by the deterministic containment suggester
(ACV Auctions, Metrogistics, Cox) because their names share no token with the customer name.
Those are exactly the ones the seed covers. Anything the seed skipped, or a payer neither the
seed nor containment reaches, is linked by a human — today that is the `link_payer` decision on
an ambiguous card, which accepts an explicit `customerId` over the API; a customer-picker in the
card UI and an unlink route are tracked follow-ups.
