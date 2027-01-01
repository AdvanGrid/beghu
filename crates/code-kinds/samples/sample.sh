#!/usr/bin/env bash
set -euo pipefail

# Where it goes.
readonly TARGET="${1:-build}"
export PATH="$HOME/bin:$PATH"
count=0

build() {
  local name=$1
  if [[ -n "$name" && $count -lt 10 ]]; then
    cargo build --release -p "$name" 2>&1 | tee "$TARGET/log"
  elif [ "$name" = 'none' ]; then
    return 1
  fi
  count=$((count + 1))
}

function clean {
  rm -rf -- "$TARGET"
}

cat <<EOF > notes.txt
Built $(date +%F) for ${USER}
if not code; then
EOF

for crate in server cli; do
  build "$crate" || { echo "failed: $crate" >&2; exit 2; }
done

case "$count" in
  0) echo nothing ;;
  *) clean ;;
esac
