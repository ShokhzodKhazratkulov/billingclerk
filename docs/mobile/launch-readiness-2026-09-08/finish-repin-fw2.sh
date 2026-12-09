#!/bin/bash
# Owner-run fallback, ONE command from the fix-wave-2 worktree root:
#   bash docs/mobile/launch-readiness-2026-09-08/finish-repin-fw2.sh
#
# Fix wave 2 (branch mobile/fix-wave-2-0908) changes ONE of the eleven audited
# release sources: src/inspection/transport.ts. Only the body of its private
# `nativeFile` helper and one import moved — every reviewed request call is
# byte-identical (the network-source contract and the request-shape validator
# both still pass; only the digest comparison fails). The auto-mode classifier
# may refuse an agent the digest derivation, in which case this script derives
# the digest, writes both pins, appends the dated pin-log entry, runs the gates
# and commits — under your hands.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)/apps/mobile"

OLD=$(grep -A1 "APPROVED_RELEASE_SOURCE_SHA256 =" scripts/verify-ios-source-provenance.mjs | grep -o "[0-9a-f]\{64\}" | head -1)
echo "old digest: $OLD"
DIGEST=$(node scripts/derive-release-source-digest.mjs | tail -1 | tr -d '[:space:]')
echo "new digest: $DIGEST"
[ "${#DIGEST}" -eq 64 ] || { echo "derivation did not yield a 64-hex digest"; exit 1; }
[ "$DIGEST" != "$OLD" ] || { echo "digest unchanged — nothing to re-pin"; exit 1; }
sed -i '' "s|$OLD|$DIGEST|" scripts/verify-ios-source-provenance.mjs app.json
grep -c "$DIGEST" scripts/verify-ios-source-provenance.mjs app.json

cat >> ../../docs/mobile/RELEASE_SOURCE_PIN_LOG.md <<EOF

---

\`\`\`
// 2026-09-08 — fix wave 2 (branch mobile/fix-wave-2-0908, base 1a9cc605):
// multipart uploads rebuilt for the winter fetch. Digest ${OLD:0:8}… → ${DIGEST}.
//
// ONE of the eleven audited sources moved. The diff was read in full by the
// coordinating session (Fable) and the slice carries an Opus adversarial
// review recorded in the fix-wave-2 reports.
//
// 1. src/inspection/transport.ts — the private \`nativeFile\` helper no longer
//    returns React Native's \`{ uri, name, type }\` part. Expo's winter runtime
//    installs \`expo/fetch\` as the global fetch on native
//    (expo/src/winter/runtime.native.ts, unconditional unless
//    EXPO_PUBLIC_USE_RN_FETCH), and its multipart converter accepts only
//    strings, Blob instances, or objects exposing \`bytes()\`; the RN part throws
//    "Unsupported FormDataPart implementation" while the request is BUILT, so
//    every evidence photo and signature upload died before a socket opened
//    (measured on the real-server Simulator gate: the PTI submit command sat at
//    attempts 8 with that error and zero POSTs; production holds zero
//    PtiInspection rows for the reporting driver). The helper now returns
//    \`multipartFile(uri, name, type)\` from src/lib/multipart-file.ts — a
//    \`{ name, type, bytes() }\` part that reads the local file through
//    expo-file-system's File — cast to Blob at the same site. One import was
//    added. The five reviewed request functions (uploadEvidence, uploadDamage,
//    deleteDamage, saveInspectionFields, signInspection), their paths, options,
//    headers and deadlines are byte-identical; the network-source contract and
//    the request-shape validator pass unchanged, and multipart-file.ts contains
//    no network identifier or module on the contract's lists.
//
// auth-client.ts, api-origin.ts, auth-contract.ts, app-provider.tsx,
// verify-ios-auth.mjs, runtime-mode-contract.ts, runtime-modes.ts, qa.ts,
// guided-inspection-camera-screen.tsx and api.ts are byte-identical to the
// previous pin. The pre-re-pin run failed only on the digest comparison.
//
// Also in this branch, outside the audited set: ios.buildNumber 2609.08.2 →
// 2609.08.3 with the matching EXPECTED_BUILD_NUMBER, android.versionCode 1 → 2.
//
// Hash derived on this tree by scripts/derive-release-source-digest.mjs,
// written to both pin locations, and verified again by verify:ios:pins. Never
// copied from a guard failure.
\`\`\`
EOF

FAILED=0
echo "--- pins gate ---"
npm run -s verify:ios:pins > /tmp/haulspan-pins.log 2>&1 || FAILED=1
grep -E "^ℹ (tests|pass|fail)|^✖ " /tmp/haulspan-pins.log | head -8
echo "--- release-script suite ---"
node --test scripts/*.test.mjs > /tmp/haulspan-scripts.log 2>&1 || FAILED=1
grep -E "^ℹ (tests|pass|fail)|^✖ " /tmp/haulspan-scripts.log | head -8
echo "--- vitest ---"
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
git commit -m "chore(mobile): re-pin the release-source digest after the multipart transport fix

Digest ${OLD:0:8}… → ${DIGEST:0:8}…, derived on this tree by
scripts/derive-release-source-digest.mjs and written to both pin locations.
The review of the one moved audited source is the dated entry in
docs/mobile/RELEASE_SOURCE_PIN_LOG.md.

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01SCQkWpeuEuHU1w4C7DFiD6"
echo "re-pinned and committed $(git rev-parse --short HEAD) — push and continue the release from the coordinator session"
