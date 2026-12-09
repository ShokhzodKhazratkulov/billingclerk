# Fixture, No-op, and Control Ledger

## Visible controls

| Surface/control | Observed behavior | Classification | Required owner |
|---|---|---|---|
| Today primary action: owner/admin/dispatcher/accountant/read-only | Opens the generic operations tab regardless of the named task | Misleading partial action | Phase 1/role workflow |
| Today primary action: driver | Opens `loads[1]`, not a server-provided next task | Fixture/index-driven partial action | Phase 4/driver state machine |
| Today metrics | Recomputed from fixture loads plus hard-coded percentages, counts, and dollar strings | Fixture | Role dashboard APIs |
| “Updated just now” | Constant label; no freshness timestamp | Misleading static status | Query metadata |
| Load search | Filters currently loaded rows locally | Functional | Keep/refactor |
| Active/At risk/Delivered/All | Filters currently loaded rows locally | Functional | Keep/refactor |
| Pull to refresh | Calls bootstrap and loads refetch, but `refreshing` is always false | Partial | Query UX |
| Load card | Pushes load detail | Functional | Keep/refactor |
| Pickup/delivery phone | Opens `tel:` URL | Functional where a contact exists | Device validation |
| Pickup/delivery navigation | Opens Apple Maps destination | Functional | Device validation |
| Inspection entry | Opens guided flow for four roles | Functional shell | Phase 4 policy/API |
| Money primary action | Empty callback | No-op | Phase 7 |
| Dispatcher “Rates” | Opens the generic read-only load-value snapshot | Label/behavior mismatch | Phase 6 |
| Driver “View latest settlement” | Empty callback | No-op | Phase 7 |
| Team/Inbox/Approval primary action | Empty callback | No-op | Phase 6/7 |
| Team roster | `demoTeam` for owner/admin/dispatcher/read-only | Fixture in production component | Phase 6 |
| Driver conversations | Hard-coded names, messages, and timestamps | Fixture | Phase 6 |
| Accountant approvals | Hard-coded payment/expense copy | Fixture | Phase 7 |
| Demo role switch | Changes profile and visible fixture loads | Functional development tool | Move outside production More |
| Location switch | Controlled permanently to `false` | Fake control | Phase 6/8 |
| Offline evidence queue row | Constant “Ready · no pending uploads”; row has no action | Fake status + no-op | Phase 5 |
| Notifications row | Pressable with no handler | No-op | Phase 6/8 |
| Privacy & security row | Pressable with no handler | No-op | Phase 8 |
| Help center row | Pressable with no handler | No-op | Product/support |
| Terms and privacy row | Pressable with no handler | No-op | Release/legal |
| Sign out | Calls Better Auth sign-out outside demo | Functional | Keep |
| Inspection Close | Returns to load detail without deleting saved evidence | Functional | Keep/refine |
| Inspection step buttons | Jump directly among Photos, Damage, Review, and Sign | Functional but unordered | Phase 1/4 |
| Angle selector | Selects the angle assigned to the next captured photo | Functional | Keep/refine |
| Physical camera | Uses Expo Camera on a device | Implemented, unverified on hardware | Phase 4/8 |
| Simulator Photos fallback | Opens the real system Photos picker | Live-verified entry | Keep |
| Add damage code | Appends a structured code without image/panel position or removal UI | Partial | Phase 4 |
| Inspection Sync | Serially uploads queued evidence/damage in real mode | Functional foreground path | Phase 5 |
| Demo inspection Sync | Generates `demo-photo-*`/`demo-damage-*` remote IDs | Simulated success | Dev-only labeling |
| Continue/Back inside inspection | Moves through four local steps | Functional | Refine |
| Finish inspection | Requires signer name, signatures, all queued items marked done, and one photo | Functional against weak policy | Phase 4 server rule |

## Fixture sources

- `apps/mobile/src/domain/fixtures.ts`
  - Four loads
  - Six profiles
  - Role metrics
  - Five team members
- `apps/mobile/src/screens/today-screen.tsx`
  - Role next-action copy
  - Static freshness text
- `apps/mobile/src/screens/team-screen.tsx`
  - Driver messages
  - Accountant approvals
- `apps/mobile/src/screens/more-screen.tsx`
  - Location, queue, notification, security, help, and legal status

## Production-screen rule

Fixtures may remain in isolated development stories or explicit preview
environments. Production screen modules must not import fixture modules. A
visible action must execute a real command, navigate to a real workflow, or be
removed.

## Phase 1 disposition update

- Today no longer imports fixture dashboard metrics or hard-coded next-action
  copy. Its action and metrics derive only from the scoped mobile loads response.
- The static “Updated just now” claim was removed.
- Money, Team, and the generic Operations role aliases were removed from Native
  Tabs until their APIs and workflows exist.
- The permanently false location switch and inactive queue, notification,
  security, help, and legal rows were removed from More.
- Development role preview and real sign-out remain because they execute real
  behavior.
- Fixture Team/Money source modules remain as inaccessible legacy code pending
  deletion after the Phase 1 route migration is fully verified.
