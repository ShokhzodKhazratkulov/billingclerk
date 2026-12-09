# Mobile Architecture Disposition

## Keep

| Area | Reason |
|---|---|
| Expo 57 / React Native 0.86 | Current native build and embedded Release bundle work |
| Expo Router | Provides typed routes, native stack integration, and deep-link foundation |
| Native stacks and native tabs | Correct platform direction; accessibility label updates and role architecture require repair |
| Better Auth Expo + SecureStore | Real session integration and secure token persistence already exist |
| TanStack Query provider | Correct server-state boundary |
| Zod response parsing | Rejects malformed API responses at the mobile boundary |
| Server `requireMobileContext` | Fails closed when a driver cannot map to exactly one active scoped row |
| `withOrg`/RLS server access | Correct tenant-isolation foundation |
| Durable file copy before evidence queueing | Prevents transient picker/camera URIs from becoming evidence records |
| Release bundle guard | Protects against Metro-only success |
| Maestro route checks | Provides reproducible live navigation evidence |

## Refactor

| Area | Required change |
|---|---|
| Tab/router configuration | Replace runtime relabeling of generic destinations with explicit role route definitions and correct accessibility metadata |
| App provider | Split auth/bootstrap, profile/capabilities, loads, demo tooling, and environment concerns |
| Load list/detail | Add detail queries, query freshness, pagination, explicit refresh state, and mutation invalidation |
| Inspection repository | Replace one serialized key/value document with normalized SQLite records and a transactional outbox |
| Inspection synchronization | Add background-safe, resumable, idempotent command/evidence transport |
| Inspection API | Unify mobile versioning and server-owned evidence requirements |
| Money formatting | Use the repository's portable integer-cent formatting authority and context-appropriate cents display |
| Demo tooling | Isolate it from production screens and label all simulated server outcomes |
| Error states | Distinguish auth, offline, permission, server, stale-cache, and corrupted-local-data recovery |

## Replace

| Area | Reason |
|---|---|
| `apps/mobile/src/design/theme.ts` | Directly imports TMA tokens; rejected visual foundation |
| `SignalCard`/`SignalAction` as universal composition | Produces repetitive card grids and generic action surfaces |
| Today composition | Same dashboard shell for every role; fixture-led hierarchy |
| Generic Money screen | Relabeled as Rates, Billing, Pay, Reports, and Money without matching workflows |
| Generic Team screen | Relabeled as Drivers, Approvals, Inbox, Activity, and Team using fixtures |
| Static More settings | Advertises controls and states that do not exist |
| Current maximum-Dynamic-Type behavior | Makes the first screen unusable |

## Delete from production paths

- Imports from `@/domain/fixtures` in production screen modules
- Empty primary-action callbacks
- Permanently false interactive switches
- Pressable settings rows without actions
- Static freshness claims
- Generated demo remote IDs presented as real synchronization

## Design-system sequencing

No replacement token or component layer will be built during Phase 1. Phase 2
must first prove the visual direction on Driver Today, Loads, Load Detail, and
Inspection at standard and accessibility text sizes. Phase 3 extracts the system
from those approved screens.
