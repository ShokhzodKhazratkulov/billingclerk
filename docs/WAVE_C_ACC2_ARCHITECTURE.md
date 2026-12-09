# Wave C ACC-2 — invoice document gate

## Binding behavior

- `Customer.requiredInvoiceDocs` is a closed `String[]` vocabulary:
  `rate-con`, `signed-bol`, `pod`, `inspection-complete`.
- `invoice.defaultRequiredDocs` supplies the default for every newly created
  Customer, including the implicit Customer create inside load ingestion.
  An untouched new Contact Book form omits the field so it inherits; after the
  requirement list is edited, an explicit empty list is a supported opt-out.
- The `org_default` migration seeds `signed-bol`; all other tenants retain the
  empty-array schema default.
- `createInvoice()` enforces the gate inside its existing `withOrg` transaction,
  after billed-retry idempotency and delivery eligibility but before allocating
  an invoice sequence number.
- Billing renders the same pure `missingInvoiceDocs()` result on the disabled
  Generate control. The load-document mutation invalidates `loadsKey`, which
  carries the compact eligibility projection. Public inspection signing happens
  in a separate browser, so Billing also exposes an explicit invoice-readiness
  refresh; window-focus refetch remains the passive cross-session path.
- The all-loads read fetches rate-confirmation and Completed-inspection evidence
  through two sequential set queries. On the production-shaped PG18 fork, the
  first relation-join draft measured ~1.34 s versus ~20 ms for the load scan;
  the set projection avoids the per-load lateral aggregate penalty.

## Evidence meanings

| Code | Satisfying evidence | Reachable path |
| --- | --- | --- |
| `rate-con` | original `sourceDocumentKey` or attached `Document.kind=ratecon` | upload ingestion or Load drawer → Documents → Ratecon |
| `signed-bol` | one Completed inspection with consignor, pickup-driver, and consignee signatures plus both signed timestamps | public pickup and delivery inspection signing |
| `pod` | Completed inspection with consignee signature and delivery signed timestamp | public delivery inspection signing |
| `inspection-complete` | `LoadInspection.status=Completed` | public delivery inspection signing |

The vocabulary-to-path test reads those concrete route/action files. It does
not generate a path registry from the vocabulary it is meant to check (C-26).

## Pre-change production measurement (2026-09-01)

- PostgreSQL 18.6, owner measurement against production.
- 32 organizations; `org_default` exists.
- 456 Customers in `org_default`; no `invoice.defaultRequiredDocs` row.
- 91 delivered, BILL, Pending financial rows in `org_default`.
- 0 of those 91 currently has a Completed inspection; `org_default` has two
  Draft inspections.

The seed therefore makes the approved policy materially active for this
carrier. It is intentionally scoped away from every other tenant.
