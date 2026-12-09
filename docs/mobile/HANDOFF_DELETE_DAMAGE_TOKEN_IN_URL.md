# Handoff: the inspection token travels in the URL on `DELETE /api/inspect/damage`

**Raised by:** the mobile agent, 2026-08-14, during the driver guard-debt pass.
**Owner of the fix:** whoever holds `src/app/**` and `src/components/**` (TMS/web). The mobile
half is written and waiting; it must not ship first.
**Status:** open. Nothing has been changed on either side.

---

## The finding

`deleteDamage` is the only reviewed mobile call that puts a credential in the URL rather than the
body or a header:

```ts
// apps/mobile/src/inspection/transport.ts:119-120
const query = new URLSearchParams({ token, id: damageId });
const response = await fetch(`${apiOrigin}/api/inspect/damage?${query.toString()}`, {
```

That `token` is the 7-day inspection bearer. Credentials in a query string reach server access
logs, proxy and CDN logs, and — on the web callers below — `Referer` headers and browser history.
The mobile fetch avoids the browser-specific half of that; the logging half applies to both.

Pre-existing from PR #355. It is called out now because the reviewed-network contract entry
blessed the shape, which turns an accident into a documented decision.

## Why the mobile agent cannot fix it alone

The server reads the credential **only** from the query string:

```ts
// src/app/api/inspect/damage/route.ts:95-96 — searchParams, and no request.json() anywhere
// in the DELETE handler.
```

`src/lib/inspection-token.test.ts:54-55` proves a null or empty token resolves to
`{state: "invalid"}`, which `route.ts:97-98` turns into a 404. So a mobile-only switch to a body
makes **every condition-mark removal 404 forever**, and `transport.ts:128-132` only short-circuits
on `code === 'damage_not_found'` — a plain 404 without that code throws. The order is not a
preference; inverting it is a permanent break for anyone on the older binary.

## What was measured, and what was not

Run against production on 2026-08-14. Both probes used a deliberately invalid token, so neither
mutated anything.

| Probe | Request | Result |
|---|---|---|
| A | `DELETE /api/inspect/damage` with `Content-Type: application/json` and `{"token":…,"id":…}` in the **body**, no query | `404 {"error":"Invalid or expired link"}` |
| B | `DELETE /api/inspect/damage?token=…&id=…` (today's shape) | `404 {"error":"Invalid or expired link"}` |
| C | `DELETE /api/mobile/v1/devices` with a JSON body, unauthenticated | `401` (auth runs before the body is read) |

**What A proves:** the platform delivers a DELETE carrying a body to the route. The reply is the
route's own token-resolution message, not a platform-level 405/411/400 — so nothing between the
client and the handler rejects or strips the request.

**Stronger evidence, already in the tree:** `src/app/api/mobile/v1/devices/route.ts:56-61` is a
shipped DELETE handler that does `mobileDeviceRevokeInputSchema.safeParse(await request.json())`.
This codebase already depends on DELETE-with-a-body working on this platform; if it did not, device
revocation would return `400 Invalid device` for every caller.

**What is still unproven, stated plainly:** no probe observed `request.json()` returning a parsed
body in production, because both routes that could show it gate on auth first. The one experiment
that closes it is an **authenticated** `DELETE /api/mobile/v1/devices` with a valid body — anything
other than `400 "Invalid device"` means the body arrived. Worth doing before writing the change,
and it needs a session the mobile agent does not have.

On this evidence the fix shape is **body**, not header. The header fallback would force a widening
of the hardcoded allowlist in `verify-ios-network-request-shape.mjs:99-105` — loosening a guard in
order to close a guard finding, which is a bad trade and an owner call if it ever comes up.

## The change, in the order it must happen

### 1. Server first, deployed and verified in production

`src/app/api/inspect/damage/route.ts`, DELETE handler: read the body, fall back to the query.

```ts
const body: unknown = await request.json().catch(() => null);
const token = bodyField(body, "token") ?? params.get("token");
const id    = bodyField(body, "id")    ?? params.get("id");
```

**The query fallback is permanent, not transitional.** `src/components/inspect/damage-section.tsx:88`
is a live query-token caller in the web TMA with no version gate, and older installed mobile
binaries will keep sending the query for as long as they exist.

Note in review that the body parse now runs before `checkRateLimit`.

The route has **no test file today**. Add `src/app/api/inspect/damage/route.test.ts` covering:
body-only → 200, query-only → 200, neither → 404.

### 2. Mobile second, only after the server is live in production

Already specified, not yet written:

1. `apps/mobile/src/inspection/transport.ts:119-125` — drop `URLSearchParams`, fetch
   `` `${apiOrigin}/api/inspect/damage` `` with `body: JSON.stringify({ token, id: damageId })` and
   headers exactly `Accept` / `Content-Type` / `Cookie`. Lines 126-141 (the 404/409 /
   `damage_not_found` / `link_race` handling) stay untouched.
2. `apps/mobile/scripts/verify-ios-network-source-contract.mjs:35-42` — the reviewed row becomes
   `{ functionName: 'deleteDamage', path: '/api/inspect/damage', method: 'DELETE', json: true }`.
   Dropping `body: false` moves it to the 5-property options list; dropping `query` moves it to the
   single-span URL check. No new guard code.
3. Re-pin `APPROVED_RELEASE_SOURCE_SHA256` via `scripts/derive-release-source-digest.mjs`, after
   every semantic validator passes and never copied out of a failure message, then append to
   `docs/mobile/RELEASE_SOURCE_PIN_LOG.md`.

An open question for the mobile side once this lands: whether to delete the `if (request.query)`
branch in `verify-ios-network-request-shape.mjs` entirely. It would foreclose query strings for
any future reviewed call. Leaving it costs nothing now that the second template span's expression
is pinned, so the recommendation is to leave it.

## Do not close this finding when only the mobile half moves

The same 7-day token travels in the query in two places the mobile agent does not own, and the
browser ones carry `Referer` and history exposure the native fetch does not:

- `src/components/inspect/damage-section.tsx:88`
- `src/app/api/inspect/state/route.ts:34`

Those are a separate TMS finding and are not covered by anything above.
