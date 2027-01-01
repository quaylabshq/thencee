#!/bin/bash
set -euo pipefail
branch=desktop-updates
endpoint="repos/$GITHUB_REPOSITORY/contents/macos.json"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
if [[ "$ORKA_OPERATION" == promote ]]; then
  curl --fail --silent --show-error --max-time 15 --max-filesize 24576 \
    "$ORKA_ROLLOUT_API/v2/desktop-updates?approved=1" --output "$work/approval.json"
fi
branch_exists=true
if ! gh api "repos/$GITHUB_REPOSITORY/git/ref/heads/$branch" --silent; then
  branch_exists=false
  if [[ "$ORKA_OPERATION" != stage && "$ORKA_OPERATION" != promote ]]; then
    echo '::error::The existing desktop update policy branch could not be read.'
    exit 1
  fi
fi
previous=()
if [[ "$branch_exists" == true ]] && gh api "$endpoint?ref=$branch" > "$work/previous.json"; then
  jq -er '.content | strings | select(length > 0)' "$work/previous.json" | base64 --decode > "$work/policy.json"
  [[ -s "$work/policy.json" ]]
  sha=$(jq -er '.sha | strings | select(length > 0)' "$work/previous.json")
  previous=(-f "sha=$sha")
else
  # An interrupted first publish can leave an empty branch. Never reset
  # sequence or withdrawals if the branch has ever carried a policy.
  if [[ "$branch_exists" == true ]]; then
    if [[ "$ORKA_OPERATION" != stage && "$ORKA_OPERATION" != promote ]]; then
      echo '::error::The existing desktop update policy could not be read.'
      exit 1
    fi
    published=$(gh api "repos/$GITHUB_REPOSITORY/commits?sha=$branch&path=macos.json&per_page=1" --jq length)
    [[ "$published" == 0 ]]
  fi
  : > "$work/policy.json"
fi
if [[ "$ORKA_OPERATION" == stage ]]; then
  node scripts/desktop-update-policy.mjs stage "$work/policy.json" \
    "$RUNNER_TEMP/desktop-release/Orka-update-manifest.json" "$RUNNER_TEMP/desktop-release/release.json"
  exit 0
fi
node scripts/desktop-update-policy.mjs "$ORKA_OPERATION" "$work/policy.json" "$work/next.json" \
  "$RUNNER_TEMP/desktop-release/release.json" "$work/approval.json"
if cmp -s "$work/policy.json" "$work/next.json"; then
  echo 'The signed feed is already current.'
  exit 0
fi
if [[ "$branch_exists" == false ]]; then
  gh api "repos/$GITHUB_REPOSITORY/git/refs" -f ref="refs/heads/$branch" -f sha="$GITHUB_SHA" --silent
fi
gh api --method PUT "$endpoint" -f branch="$branch" -f message="Publish desktop update policy ($ORKA_OPERATION)" \
  -f content="$(base64 < "$work/next.json" | tr -d '\n')" ${previous[@]+"${previous[@]}"} --silent
