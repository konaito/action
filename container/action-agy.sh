#!/bin/sh
# 同じログインの agy を同時に動かすと、トークンの更新がぶつかる（docs/09）。1つずつ順に動かす。
# -o は、agy が残した子に鍵を持たせない
set -eu
RUN="${AGENT_CLOUD_RUN:-/tmp/agent-cloud}"
mkdir -p "$RUN"
exec flock -o -w "${ACTION_AGY_LOCK_WAIT:-600}" "$RUN/agy.lock" node /opt/agent-cloud/action-agy.mjs "$@"
