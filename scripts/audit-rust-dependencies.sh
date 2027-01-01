#!/usr/bin/env bash
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

manifest=apps/mac/src-tauri/Cargo.toml
# Keyring also locks an optional async Secret Service backend. No shipped
# feature or target enables it. Only ignore its advisories when the resolved
# graph for every target and feature confirms that both crates are absent.
resolved=$(cargo tree --locked --workspace --manifest-path "$manifest" --target all \
  --all-features --prefix none --format '{p}')
if grep -Eq '^(zbus|zvariant) v' <<<"$resolved"; then
  cargo-audit audit --file "${manifest%/*}/Cargo.lock"
else
  cargo-audit audit --file "${manifest%/*}/Cargo.lock" \
    --ignore RUSTSEC-2026-0724 --ignore RUSTSEC-2026-0740 --ignore RUSTSEC-2026-0741 \
    --ignore RUSTSEC-2026-0752
fi
