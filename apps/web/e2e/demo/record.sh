#!/usr/bin/env bash
# Record the demo videos (opt-in, synthetic data only): ./e2e/demo/record.sh [admin|grader]
# Holds the shared e2e lock for the run, releases it only after Playwright's servers have stopped and the ports are
# free, then encodes the recordings (e2e/demo/encode.ts).
set -u
cd "$(dirname "$0")/../.."
LOCK=/tmp/rosgrader-e2e.lock
until mkdir "$LOCK" 2>/dev/null; do sleep 15; done
echo "$$ s25-demo $(date)" > "$LOCK/owner"
release() { node e2e/support/wait-ports.mjs; rm -rf "$LOCK"; }
trap release EXIT INT TERM
spec="e2e/demo"; [ $# -gt 0 ] && spec="e2e/demo/$1.spec.ts"
DEMO=1 npx playwright test "$spec" --reporter=line; rc=$?
# the servers are gone once Playwright exits: free the ports and the lock before the (slow) encoding
release; trap - EXIT INT TERM
[ $rc -eq 0 ] || exit $rc
npx tsx e2e/demo/encode.ts
