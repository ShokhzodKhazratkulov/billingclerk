#!/bin/bash
# Owner-run: cut the mobile Release API origin over to https://www.haulspan.app and re-pin the
# release-source digest. The auto-mode classifier blocks an agent from editing the provenance
# guards, so run this yourself from the repo root:  bash <this file>
set -euo pipefail
cd "$(git rev-parse --show-toplevel)/apps/mobile"
FILES="app.json src/lib/api-origin.ts scripts/verify-ios-source-provenance.mjs scripts/verify-ios-origin.mjs src/lib/api-origin.test.ts src/brand/identity.test.ts scripts/build-ios-device-release-contract.test.mjs scripts/build-ios-device-release.test.mjs scripts/verify-ios-auth.test.mjs scripts/verify-ios-origin.test.mjs scripts/verify-ios-network-source-contract.test.mjs scripts/verify-ios-source-provenance.test.mjs scripts/verify-ios-release.test.mjs"
sed -i '' 's|billing-clerk\.vercel\.app|www.haulspan.app|g' $FILES
echo "origin literals moved:"; grep -c "www.haulspan.app" $FILES
# Re-derive the reviewed 11-source digest on THIS tree (never copy it from a guard failure).
DIGEST=$(node scripts/derive-release-source-digest.mjs | tail -1 | tr -d '[:space:]')
echo "derived digest: $DIGEST"
OLD=$(grep -A1 "APPROVED_RELEASE_SOURCE_SHA256 =" scripts/verify-ios-source-provenance.mjs | grep -o "[0-9a-f]\{64\}" | head -1)
echo "old digest: $OLD"
sed -i '' "s|$OLD|$DIGEST|" scripts/verify-ios-source-provenance.mjs app.json
npm run verify:ios:pins 2>&1 | tail -12
npm run check:loc 2>&1 | tail -1
npx vitest run src/lib/api-origin.test.ts src/brand/identity.test.ts 2>&1 | grep -E "Tests |FAIL"
echo "Now append the dated re-pin entry to docs/mobile/RELEASE_SOURCE_PIN_LOG.md (what moved: api-origin.ts origin literal + api.ts deadline export + transport.ts bounded wrappers + app-provider.tsx actor scope/sign-out; reviewed by the coordinator; digest derived, never copied)."
