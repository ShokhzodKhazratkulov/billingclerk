#!/usr/bin/env bash
set -euo pipefail

if [[ -z "${OPENAI_API_KEY:-}" ]]; then
  echo "OPENAI_API_KEY is required in environment" >&2
  exit 1
fi

OUT_DIR="${1:-public/frames}"
GENERATOR="/Users/usaidkhujaev/.codex/skills/.system/imagegen/scripts/image_gen.py"

mkdir -p "$OUT_DIR"

run_generate() {
  local name="$1"
  local prompt="$2"
  python3 "$GENERATOR" generate \
    --model gpt-image-2 \
    --out "$OUT_DIR/$name" \
    --size 1024x1024 \
    --quality high \
    --augment \
    --prompt "$prompt"
}

run_generate "open-from-telegram.png" "Use case: ui-mockup. Primary request: polished studio-style instructional state for launching a Telegram Mini App from the Telegram bot; phone in Telegram shell opening an in-bot mini-app button and opening My Loads." 
run_generate "no-loads.png" "Use case: productivity-visual. Primary request: polished studio-style empty loads state for a Telegram Mini App list screen, calm neutral palette, one truck icon, minimal UI chrome." 
run_generate "no-settlements.png" "Use case: productivity-visual. Primary request: polished studio-style empty settlements state with wallet card and payout summary blocks, friendly logistics finance theme." 
run_generate "owner-settlement-preview.png" "Use case: ui-mockup. Primary request: owner-facing settlements preview in Telegram Mini App, showing owner role chip and instruction to ask driver to open Mini App in Telegram." 
run_generate "load-load-error.png" "Use case: productivity-visual. Primary request: polished studio-style load load error state for logistics screen, route map panel with a retry affordance." 
run_generate "query-error.png" "Use case: ui-mockup. Primary request: polished generic query error state on a mobile logistics interface with retry action." 
run_generate "inspection-invalid.png" "Use case: productivity-visual. Primary request: inspection link invalid state for a logistics mini-app, calm neutral colors, warning icon and clear recovery cue." 
run_generate "inspection-expired.png" "Use case: productivity-visual. Primary request: expired inspection link state for a logistics mini-app, timer motif and clear action prompt." 
run_generate "inspection-revoked.png" "Use case: productivity-visual. Primary request: revoked inspection link state for a logistics mini-app, secure lock icon and secure access guidance."

echo "Generated assets in $OUT_DIR"
