#!/bin/bash
# Run by a Claude Code cloud environment's setup script, whose filesystem result
# is snapshotted and reused by later sessions. The setup script, which starts in
# the directory holding the checkout:
#
#   [ -f hyperindex/.claude/warm-cloud-caches.sh ] && bash hyperindex/.claude/warm-cloud-caches.sh
#   exit 0
#
# The snapshot is rebuilt about weekly or when the setup script's own text
# changes, so an edit here reaches sessions only then.
#
# Not a SessionStart hook: a hook runs on every start and its result is not
# snapshotted, and a developer's own machine is already warm.
#
# Nothing here may fail or run long. A non-zero exit stops the session from
# starting, and a setup script that takes more than roughly five minutes is not
# snapshotted, so it would run again at every start. The addon build and the
# test build do not fit in that; clippy, which every push runs, does when capped.

cd "$(dirname "$0")/.." || exit 0
export PATH="$HOME/.cargo/bin:$PATH"

# Fetches the binary; the server it starts does not survive the snapshot.
.claude/hooks/start-clickhouse.sh &
pnpm install --frozen-lockfile &
# The first cargo call in the checkout also installs the pinned toolchain and
# downloads every crate.
(cd packages/cli && timeout 180 cargo clippy --quiet --all-targets --all-features)
wait
exit 0
