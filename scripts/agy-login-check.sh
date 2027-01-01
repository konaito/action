#!/usr/bin/env bash
# t3 の画面の「Sign in」で入れた agy のログインを、定時の task の action-agy が使えることを、本物の agy で確かめる
# （docs/09 の「定時の run で agy を使う」）。コンテナはネットにつながず、Google の宛先は中の偽のサーバーなので、アカウントは要らない。
# action-agy は agy の help に無いフラグで置き場を指すので、agy の版を上げるときは必ず流す。
#   scripts/agy-login-check.sh [イメージ]   省くと action:agy-login をビルドしてから確かめる
# 1つでも外れたら終了コード 1
set -euo pipefail
cd "$(dirname "$0")/.."
IMAGE=${1:-}
if [ -z "$IMAGE" ]; then
  IMAGE=action:agy-login
  docker build --platform linux/amd64 -q -t "$IMAGE" container/ >/dev/null
fi
docker run --rm --platform linux/amd64 --network none -u root -v "$PWD/scripts:/check:ro" \
  --add-host accounts.google.com:127.0.0.1 --add-host oauth2.googleapis.com:127.0.0.1 \
  --add-host www.googleapis.com:127.0.0.1 --add-host daily-cloudcode-pa.googleapis.com:127.0.0.1 \
  "$IMAGE" bash /check/agy-login-inside.sh
