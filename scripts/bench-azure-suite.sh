#!/usr/bin/env bash
# Runs scripts/bench-azure.mts over every clip in <dataDir>/clips.tsv, one at a time.
#
#   scripts/bench-azure-suite.sh <dataDir> <runTag> <config> [phrases.json] [envFile]
#
# Reads <dataDir>/audio/<clip>.pcm, writes <dataDir>/runs/<runTag>/<clip>.json, and
# books audio in <dataDir>/ledger.tsv. Stops at the first refusal or Azure error:
# bench-azure.mts owns the budget, hub and ABORT checks.
set -euo pipefail
data=$1 tag=$2 config=$3 phrases=${4:-} envfile=${5:-}
repo=$(cd "$(dirname "$0")/.." && pwd)
tail -n +2 "$data/clips.tsv" | while IFS=$'\t' read -r clip _video _start lang _why; do
  out="$data/runs/$tag/$clip.json"
  if [[ -f $out ]]; then echo "skip $tag/$clip (exists)"; continue; fi
  "$repo/node_modules/.bin/tsx" "$repo/scripts/bench-azure.mts" \
    --lang "$lang" --pcm "$data/audio/$clip.pcm" --config "$config" \
    --ledger "$data/ledger.tsv" --label "$tag:$clip" --out "$out" \
    ${phrases:+--phrases-file "$phrases"} ${envfile:+--env "$envfile"} </dev/null
done
