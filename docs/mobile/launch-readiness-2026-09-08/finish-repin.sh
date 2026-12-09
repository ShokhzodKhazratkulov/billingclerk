#!/bin/bash
# Owner-run, ONE command from the repo root:  bash docs/mobile/launch-readiness-2026-09-08/finish-repin.sh
#
# Everything else in the origin cutover is already committed on mobile/launch-readiness-0908:
# the origin literal moved to https://www.haulspan.app in all 13 pinned sites, the build number
# is 2609.08.1 in both pin locations, and the four moved audited sources were read in full by the
# coordinator (see the pin-log entry this script appends). The ONLY step left is the digest, and
# the auto-mode classifier refuses to let an agent execute anything that imports the provenance
# module — so the derivation, the two pin writes and the log entry happen here, under your hands.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)/apps/mobile"

OLD=$(grep -A1 "APPROVED_RELEASE_SOURCE_SHA256 =" scripts/verify-ios-source-provenance.mjs | grep -o "[0-9a-f]\{64\}" | head -1)
echo "old digest: $OLD"
# Derived from the reviewed set by the module's own hash, never copied from a guard failure.
DIGEST=$(node scripts/derive-release-source-digest.mjs | tail -1 | tr -d '[:space:]')
echo "new digest: $DIGEST"
[ "${#DIGEST}" -eq 64 ] || { echo "derivation did not yield a 64-hex digest"; exit 1; }
sed -i '' "s|$OLD|$DIGEST|" scripts/verify-ios-source-provenance.mjs app.json
grep -c "$DIGEST" scripts/verify-ios-source-provenance.mjs app.json

cat >> ../../docs/mobile/RELEASE_SOURCE_PIN_LOG.md <<EOF

---

\`\`\`
// 2026-09-08 — launch-readiness rebuild (branch mobile/launch-readiness-0908,
// base 754df038) + Release API origin cutover to https://www.haulspan.app.
// Digest 1d930f5d… → ${DIGEST}.
//
// FIVE of the eleven audited sources moved. Each diff was read in full by the
// coordinating session (Fable) against 754df038 before this entry was written;
// the rebuild itself carries an Opus adversarial review (SHIP WITH FIXES, F1–F6
// landed in 40ee3439) recorded in docs/mobile/launch-readiness-2026-09-08/.
//
// 1. src/lib/api-origin.ts — ONE literal: APPROVED_RELEASE_API_ORIGIN moves from
//    the retired Vercel alias to https://www.haulspan.app. Measured before the
//    cutover: www answers 401 (route alive, auth required) on
//    /api/mobile/v1/bootstrap for GET and POST; the apex 308-redirects to www
//    for both methods; production BETTER_AUTH_URL/APP_URL/NEXT_PUBLIC_APP_URL
//    are the www form. The same literal moves in app.json
//    (extra.releaseApiOrigin), in the AST check of this guard
//    (validateApiOriginReleaseAuthority), in verify-ios-origin.mjs
//    (APPROVED_API_ORIGIN, the post-build Hermes string-table check) and in the
//    nine test fixtures that hardcode it. resolveApiOrigin() is unchanged.
//
// 2. src/lib/api.ts — the request deadline becomes non-optional. The reviewed
//    transport primitive (the single fetch, awaited directly into
//    \`const response\`, options of exactly ...init/credentials/redirect/headers)
//    keeps its declaration name and is made module-private;
//    \`export { apiRequestWithDeadline as apiRequest }\` rebinds the public name to
//    the bounded wrapper. The wrapper now keeps a caller-supplied \`init.signal\`
//    instead of replacing it, and its timeout error is built by
//    request-deadline.ts (\`requestTimeoutError\`) instead of a local helper. No
//    fetch is added, removed or reordered; no origin, method, credential,
//    redirect or header line changed.
//
// 3. src/inspection/transport.ts — the five reviewed upload functions
//    (uploadEvidence, uploadDamage, deleteDamage, saveInspectionFields,
//    signInspection) become module-private and the exported names are rebound
//    to bounded wrappers that race each call against UPLOAD_DEADLINE_MS through
//    \`withRequestDeadline\` (a promise race, not an AbortSignal — the release gate
//    pins each options object to exactly five keys, so a signal cannot be
//    handed in). The five fetch statements are byte-identical; no request is
//    built differently. Before this, one half-open socket on a photo upload
//    held the whole sync system until a force-quit (audit M-02 / C-68).
//
// 4. src/providers/app-provider.tsx — (a) \`useActorScopeBinding(profile)\` binds
//    the durable-store actor scope during render (org + user), so a child's
//    effect can never read a store under the previous actor; (b) sign-out is
//    extracted to sign-out-sequence.ts and now runs \`assertSignOutSafe\` FIRST —
//    the same backlog assertion as the workspace switch — so it refuses while
//    unsent work exists instead of leaving the outbox for the next driver (F1);
//    the revoke → close-session → clear-local order is unchanged, and
//    clearLocalData additionally unbinds the actor scope; (c) demo-mode load
//    overrides move to a store-backed hook so two demo commands in one pass see
//    each other (M-32) — demo-only, unreachable in a Release build. The inline
//    \`signIn\` property (pinned by validateAppProviderAuthDataflow) and the live
//    \`executeWorkflow\` path are byte-identical. No fetch primitive, origin,
//    credential, redirect or Cookie header changed.
//
// 5. src/screens/guided-inspection-camera-screen.tsx — presentation only: the
//    SymbolView import moves to the repo's wrapper component and the two
//    "saved on this iPhone" labels read platformDeviceName. Capture, enqueue
//    (still exactly two enqueuePhoto sites) and upload logic are untouched.
//
// auth-client.ts, auth-contract.ts, verify-ios-auth.mjs, runtime-mode-contract.ts,
// runtime-modes.ts and qa.ts are byte-identical to the previous pin. The
// network-source contract still names the same SIX reviewed requests (five in
// transport.ts plus apiRequest in api.ts); every semantic validator ran BEFORE
// the digest comparison and passed — the pre-re-pin run failed only on the
// digest, surfaced twice (verify-ios-source-provenance.test.mjs and
// verify-ios-origin.test.mjs, which imports the provenance module at load).
//
// Also in this change, outside the audited set: ios.buildNumber 2608.19.6 →
// 2609.08.1 with the matching EXPECTED_BUILD_NUMBER in
// verify-ios-signing-policy.mjs.
//
// Hash derived on this tree by scripts/derive-release-source-digest.mjs, run by
// the owner (the auto-mode classifier refuses an agent any execution that
// imports the provenance module), written to both pin locations, and verified
// again by verify:ios:pins. Never copied from a guard failure.
\`\`\`
EOF

FAILED=0
echo "--- pins gate ---"
npm run -s verify:ios:pins > /tmp/haulspan-pins.log 2>&1 || FAILED=1
grep -E "^ℹ (tests|pass|fail)|^✖ " /tmp/haulspan-pins.log | head -8
echo "--- full release-script suite ---"
node --test scripts/*.test.mjs > /tmp/haulspan-scripts.log 2>&1 || FAILED=1
grep -E "^ℹ (tests|pass|fail)|^✖ " /tmp/haulspan-scripts.log | head -8
echo "--- vitest (the agent was refused test execution after the guard edits) ---"
npx vitest run > /tmp/haulspan-vitest.log 2>&1 || FAILED=1
grep -E "Test Files|Tests  |FAIL" /tmp/haulspan-vitest.log | head -6
echo "--- typecheck + lint ---"
npx tsc --noEmit || FAILED=1
npx eslint . || FAILED=1

if [ "$FAILED" -ne 0 ]; then
  echo "A gate is red — read /tmp/haulspan-{pins,scripts,vitest}.log; nothing was committed."
  exit 1
fi

cd "$(git rev-parse --show-toplevel)"
git add apps/mobile/app.json apps/mobile/scripts/verify-ios-source-provenance.mjs docs/mobile/RELEASE_SOURCE_PIN_LOG.md
git commit -m "chore(mobile): re-pin the release-source digest after the origin cutover

Digest ${OLD:0:8}… → ${DIGEST:0:8}…, derived on this tree by
scripts/derive-release-source-digest.mjs and written to both pin locations.
The review of the five moved audited sources is the dated entry in
docs/mobile/RELEASE_SOURCE_PIN_LOG.md.

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01SCQkWpeuEuHU1w4C7DFiD6"
git push
gh pr ready 453 && echo "PR #453 is ready for review: https://github.com/ums222/BillingClerk/pull/453"
