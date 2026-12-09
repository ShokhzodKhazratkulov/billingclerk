#!/usr/bin/env bash
# Re-pin the iOS release-origin source digest after fix wave 4b moved ONE audited
# source (src/inspection/transport.ts: the sign command's declared name). Run from
# any directory inside the repo; edits both pins and appends the pin log.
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
// 2026-09-09 — fix wave 4b (branch mobile/fix-wave-4b-0909, base b07967da):
// the legal signer name travels on the sign command. Digest ${OLD:0:8}… → ${DIGEST}.
//
// ONE of the audited sources moved. The diff was read in full by the
// coordinating session (Fable), which also owns the root-cause reproduction
// (D-2026-0909-9, C-81) and the durability lens review recorded in the
// fix-wave-4b reports.
//
// 1. src/inspection/transport.ts — \`signInspection\` gains an optional fifth
//    parameter \`declaredSignerName\` (the name stamped on the sign-inspection
//    command at finish, the value the driver saw and readiness gated).
//    \`const signerName = declaredSignerName?.trim() || session.signerName\`
//    replaces the two send-time reads of \`session.signerName\` in the
//    consignorName / consigneeName multipart parts and in the readiness
//    throw. A command minted by an older build carries null and falls back to
//    the session. No request path, method, header, option, deadline or import
//    changed; the network-source contract and the request-shape validator pass
//    unchanged. The other audited sources are byte-identical to the previous pin.
//
// Verified before this pin: mobile vitest 205 files / 3,542 tests; tsc; eslint;
// LOC; root targeted vitest with the real DB 61 files / 612 tests; root tsc;
// npm run build exit 0.
\`\`\`
EOF
echo "pin log appended"
