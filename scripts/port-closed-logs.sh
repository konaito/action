#!/usr/bin/env bash
# Cloudflare に出した導入の Workers Logs から、コンテナの3780番への通信が落ちた行を数え、1行の JSON で出す。
# 読むだけで、画面にもコンテナにも触らない。手元での数え方は scripts/port-closed-check.sh
#
#   scripts/port-closed-logs.sh [さかのぼる日数（既定は7）]
#
# lines は残っている行の数、oldest は行が残っているいちばん古い区切りの時刻（UTC）。Workers Logs は古い行を消すので、数えたのは oldest から後になる。
# closed は「Container port connection closed unexpectedly」を含む行、retried はそのうち1回目の失敗で、送り直した行、relay は中継が 502 を返した行、
# history は履歴の読み込みの失敗の記録。control は、画面を開けば必ず出る要求の行（api/status）があるかで、0 なら検索が動いていない。数えるのは5件まで
# 終了コードは、closed が 0 なら 0、1件でもあれば 4、読めないか control が 0 なら 1
set -euo pipefail
cd "$(dirname "$0")/.."; . scripts/config.sh
export CLOUDFLARE_ACCOUNT_ID="${ACTION_ACCOUNT:-}"; PATH="$PWD/node_modules/.bin:$PATH"
LIMIT=1000; TO=$(date +%s)000; FROM=$((TO - ${1:-7} * 86400000))
query() { "${CF:-cf}" o11y telemetry query --body "$1"; }
body() { jq -nc --arg s "$ACTION_NAME" --argjson f "$FROM" --argjson t "$TO" --argjson l "${3:-$LIMIT}" --arg id "action-port-closed-$1" --argjson more "$2" \
  '{queryId:$id,timeframe:{from:$f,to:$t},limit:$l,parameters:{filters:[{key:"$metadata.service",operation:"eq",type:"string",value:$s}]}}*$more'; }
hits() { # <名前> <探す語> [あるかだけを見るときの件数]
  local b r
  b="$(body "$1" "$(jq -nc --arg n "$2" '{view:"events",parameters:{needle:{value:$n,isRegex:false}}}')" "${3:-}")"
  r="$(query "$b")"
  jq -e --argjson l "$LIMIT" --arg some "${3:-}" '.events.events|type=="array" and ($some != "" or length<$l)' <<<"$r" >/dev/null || { echo "$1 の行が読めないか、$LIMIT 件を超えた。さかのぼる日数を短くする" >&2; exit 1; }
  jq -c '[.events.events[]|{at:((.timestamp // ."$metadata".timestamp)/1000|floor|todate),text:((."$metadata".message // "")|.[0:120])}]|sort_by(.at)' <<<"$r"
}
LINES="$(body lines '{"view":"calculations","chart":true,"parameters":{"calculations":[{"operator":"count"}]}}')"
TOTAL="$(query "$LINES")"
jq -e '.calculations[0].aggregates[0].count|type=="number"' <<<"$TOTAL" >/dev/null || { echo "行の数が読めない" >&2; exit 1; }
CLOSED="$(hits closed "Container port connection closed unexpectedly")"
RETRIED="$(hits retried "retry: Container port connection closed unexpectedly")"
RELAY="$(hits relay "relay:")"
HISTORY="$(hits history "history-sync-failed")"
CONTROL="$(hits control "api/status" 5)"
OUT=$(jq -nc --argjson total "$TOTAL" --argjson closed "$CLOSED" --argjson retried "$RETRIED" --argjson relay "$RELAY" --argjson history "$HISTORY" --argjson control "$CONTROL" --argjson f "$FROM" --argjson t "$TO" '
  [$total.calculations[0].series[]|select(([.data[].value // 0]|add) > 0)|.time] as $kept
  | {from:($f/1000|todate), to:($t/1000|todate), lines:$total.calculations[0].aggregates[0].count, oldest:($kept|min), newest:($kept|max),
     closed:($closed|length), retried:($retried|length), relay:($relay|length), history:($history|length), control:($control|length),
     first:($closed|.[0:5])}')
echo "$OUT"
jq -e '.control>0' <<<"$OUT" >/dev/null || { echo "control が 0。検索が動いていないか、この期間に画面を開いていない。closed の 0 は根拠にならない" >&2; exit 1; }
jq -e '.closed==0' <<<"$OUT" >/dev/null || exit 4
