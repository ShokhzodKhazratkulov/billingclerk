# JKX Resend shutdown

The owner instructed that no further external emails be sent and that all production Resend delivery be off for JKX Logistics LLC.

- Exact company: `org_default`, verified against the live Organization and active Owner membership.
- Invoice and statement auto-email were already off. All six active email alert rules were disabled through the production settings UI. A read-only production transaction confirmed zero enabled effective email rules at 2026-09-18 17:08 UTC.
- Deployment setting: `RESEND_DISABLED_ORG_IDS=org_default`, Production only. This blocks invitations, invoices, statements (including manual sends), reports, notification digests, and billing digests at their shared Resend transport. It requires a new deployment when changed.
- Shared Resend credentials/domain remain available to other companies. Gmail, Telegram, in-app alerts, and authentication are separate services.
- No additional email test is authorized. Verify with production readiness/settings reads and mocked transport tests; do not submit a real send.
- Release status: implementation under validation; do not claim the central block is live until the production deployment and company readiness response are verified.
