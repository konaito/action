#!/usr/bin/env bash
# 手元の vite と Docker で、Worker からコンテナの3780番への通信が「Container port connection closed unexpectedly.」で落ちる回数を数える（#2）。
# 同じ要求を3つの道で流し、マスごとに1行の JSON で出す。Claude の鍵は要らず、課金されない。
#   worker  vite の先の Worker の中継を通す。workerd がサイドカーの口に CONNECT して t3 に届く
#   tunnel  workerd を通さず、ホストに出ているサイドカーの口に同じ CONNECT をして t3 に届く
#   direct  コンテナの中から t3 へ直に送る
# worker だけが落ちれば workerd の側、tunnel も落ちれば Docker とサイドカーの側、direct も落ちれば t3 の側で切れている。
#
#   scripts/port-closed-check.sh [記録の置き場]
#
#   CELLS="同時数:間隔のミリ秒:回数[:形] ..."  流すマス。既定は下の CELLS。形は scripts/port-closed-drive.mjs の頭にあり、省くと PATTERN
#   PATTERN=<形>                           既定は post。workerd 1.20261208.1 で落ちるのは、204 で答えられる POST を混ぜて、間隔を空けたときだった。
#                                          fetch の形は落ちる回数が多いが、回によって大きく違う。既定のマスを全部流すと4分半ほどかかる
#   VIA="worker tunnel direct"             流す道。既定は3つ全部
#   LOAD=<本数>                            流している間、手元で yes を何本動かすか。既定は 0
#   WARM=<秒>                              yes を動かしてから、数え始めるまで待つ秒数。既定は 60
#   AC_URL=http://localhost:<port>         動いている手元の action。無ければ vite を自分で起こして、終わったら止める
#   AC_DEV_LOG=<ファイル>                  AC_URL の vite のログ。あれば、中継が失敗を書いた行も数える
#   MINIFLARE_WORKERD_PATH=<workerd>       vite を自分で起こすときに、別の版の workerd で動かす
#
# failed は、応答が 500 以上か、応答が来なかった回数。others は、そのうち GET でない方の分。worker の行の thrown は、3780番への通信が投げた回数で、
# 送り直して通った分も入る。tcp は、コンテナの中の TCP の数の増えた分で、active は新しく作られたトンネルの数になる。
# main は自分で起こしたときだけ、終わったら止める。t3 の画面を開いたブラウザがあると、その要求も混ざる。
# 終了コードは、worker の failed と thrown が全部 0 なら 0、1回でもあれば 1、用意ができなければ 2
set -euo pipefail
cd "$(dirname "$0")/.."
. scripts/on-exit.sh
OUT="${1:-}"; [ -z "$OUT" ] || mkdir -p "$OUT"
CELLS="${CELLS:-7:300:700:fetch 4:300:240:post 4:300:240:get}"
PATTERN="${PATTERN:-post}"
VIA="${VIA:-worker tunnel direct}"
LOAD="${LOAD:-0}"
WARM="${WARM:-60}"
PATHS=(/.well-known/t3/environment /api/auth/session)
THROWN="connection closed unexpectedly"
NAME="$(node -e 'try{console.log(require("./action.config.json").name)}catch{console.log("action")}')"
WORK="$(mktemp -d)"
VITE_PID=""; STARTED=""; LOAD_PIDS=""
free_port() { local p="$1"; while lsof -nP -iTCP:"$p" -sTCP:LISTEN >/dev/null 2>&1; do p=$((p + 1)); done; echo "$p"; }

if [ -n "${AC_URL:-}" ]; then
  URL="$AC_URL"; LOG="${AC_DEV_LOG:-}"
else
  [ -f .env ] || { echo ".env が無い。AGENT_CLOUD_SECRET と DEV_NO_AUTH=1 を書く（.claude/skills/verify-action/SKILL.md の「手元」）" >&2; exit 2; }
  URL="http://localhost:$(free_port 5590)"; LOG="$WORK/vite.log"
fi
case "$URL" in http://localhost:*|http://127.0.0.1:*) ;; *) echo "AC_URL は手元（http://localhost:<port>）にしてください: $URL" >&2; exit 2 ;; esac

api() { curl -sS -m 30 -X "$1" "$URL/action/api/$2" -H "origin: $URL" -H 'content-type: application/json'; }
phase() { api GET status 2>/dev/null | jq -r .phase 2>/dev/null || true; }
stop_load() { for p in $LOAD_PIDS; do { kill "$p" && wait "$p"; } 2>/dev/null || true; done; LOAD_PIDS=""; }
cleanup() {
  stop_load
  if [ -n "$STARTED" ]; then
    api POST stop >/dev/null 2>&1 || true
    for _ in $(seq 60); do [ "$(phase)" = stopped ] && break; sleep 2; done
  fi
  [ -z "$VITE_PID" ] || kill "$VITE_PID" 2>/dev/null || true
  [ -z "$OUT" ] || [ ! -f "$WORK/vite.log" ] || cp "$WORK/vite.log" "$OUT/vite.log"
  rm -rf "$WORK"
}
on_exit cleanup
containers() { docker ps --format '{{.Names}}' | grep -E "^workerd-[0-9a-f]+-${NAME}-[A-Za-z]+Sandbox-[0-9a-f]+$" || true; }
load_now() { sysctl -n vm.loadavg | awk '{print $2}'; }
log_size() { if [ -n "$LOG" ] && [ -f "$LOG" ]; then wc -c <"$LOG" | tr -d ' '; else echo 0; fi; }
thrown_since() { if [ -n "$LOG" ] && [ -f "$LOG" ]; then tail -c "+$(($1 + 1))" "$LOG" | grep -c "$THROWN" || true; else echo null; fi; }
tcp_now() { docker exec "$C" awk '/^Tcp:/ { if (!n) { for (i = 2; i <= NF; i++) k[i] = $i; n = 1 } else for (i = 2; i <= NF; i++) v[k[i]] = $i } END { printf "{\"active\":%d,\"passive\":%d,\"attemptFails\":%d,\"estabResets\":%d,\"outRsts\":%d}\n", v["ActiveOpens"], v["PassiveOpens"], v["AttemptFails"], v["EstabResets"], v["OutRsts"] }' /proc/net/snmp; }

if [ -z "${AC_URL:-}" ]; then
  node_modules/.bin/vite --port "${URL##*:}" --strictPort >"$LOG" 2>&1 & VITE_PID=$!
  for _ in $(seq 300); do [ -n "$(phase)" ] && break; kill -0 "$VITE_PID" 2>/dev/null || { tail -20 "$LOG" >&2; exit 2; }; sleep 2; done
fi
now="$(phase)"
[ -n "$now" ] || { echo "$URL の action が答えない" >&2; exit 2; }
if [ "$now" != running ]; then
  STARTED=1; api POST start >/dev/null
  for _ in $(seq 150); do [ "$(phase)" = running ] && break; sleep 2; done
  [ "$(phase)" = running ] || { echo "main が起きない" >&2; api GET status | jq -c '{phase,lastError}' >&2; exit 2; }
fi
C="$(containers | head -1)"
[ -n "$C" ] || { echo "main のコンテナが見つからない（名前は ${NAME}）" >&2; exit 2; }
INGRESS="$(docker port "$C-proxy" | sed -n 's/.*-> 0\.0\.0\.0:\([0-9]*\)$/\1/p' | head -1)"
[ -n "$INGRESS" ] || { echo "サイドカー（${C}-proxy）の、ホストに出ている口が見つからない" >&2; exit 2; }
WORKERD="${MINIFLARE_WORKERD_PATH:-node_modules/workerd/bin/workerd}"
jq -nc --arg commit "$(git rev-parse --short HEAD)$(git diff --quiet HEAD -- lib durable-objects routes middleware container || echo +)" --arg workerd "$("$WORKERD" --version 2>&1 | head -1)" \
  --arg image "$(docker inspect -f '{{.Config.Image}}' "$C")" --arg t3 "$(docker exec -u node "$C" curl -sS -m 10 http://localhost:3780/.well-known/t3/environment | jq -r .serverVersion)" \
  --arg cells "$CELLS" --arg pattern "$PATTERN" --arg via "$VIA" --argjson load "$LOAD" '{commit:$commit,workerd:$workerd,image:$image,t3:$t3,pattern:$pattern,via:$via,cells:$cells,yes:$load}' | tee "$WORK/head.json"

T3_BEARER="$(docker exec -u node "$C" t3 auth session issue --token-only --ttl 1h --label port-closed-check 2>/dev/null | tr -d '\r\n')"
[ -n "$T3_BEARER" ] || { echo "t3 の bearer を作れない" >&2; exit 2; }
export T3_BEARER
drive() {
  case "$1" in
    worker) env -u T3_BEARER node scripts/port-closed-drive.mjs "$URL" "$conc" "$gap" "$n" fresh "$form" "${PATHS[@]}" ;;
    tunnel) node scripts/port-closed-drive.mjs http://localhost:3780 "$conc" "$gap" "$n" "tunnel:$INGRESS" "$form" "${PATHS[@]}" ;;
    direct) docker exec -i -u node -e T3_BEARER "$C" node --input-type=module - http://localhost:3780 "$conc" "$gap" "$n" keep "$form" "${PATHS[@]}" <scripts/port-closed-drive.mjs ;;
    *) echo "VIA に書けるのは worker、tunnel、direct: $1" >&2; exit 2 ;;
  esac
}

for ((i = 0; i < LOAD; i++)); do yes >/dev/null & LOAD_PIDS="$LOAD_PIDS $!"; done
[ -z "$LOAD_PIDS" ] || sleep "$WARM"
bad=0
: >"$WORK/cells.jsonl"
for cell in $CELLS; do
  IFS=: read -r conc gap n form <<<"$cell"
  form="${form:-$PATTERN}"
  for via in $VIA; do
    l0="$(load_now)"; at="$(log_size)"; t0="$(tcp_now)"
    r="$(drive "$via")"
    t1="$(tcp_now)"; l1="$(load_now)"
    thrown=null; [ "$via" != worker ] || thrown="$(thrown_since "$at")"
    jq -c --arg cell "$cell" --arg form "$form" --arg via "$via" --argjson thrown "$thrown" --argjson t0 "$t0" --argjson t1 "$t1" --argjson l0 "$l0" --argjson l1 "$l1" \
      '{cell:$cell,form:$form,via:$via}+.+{thrown:$thrown,tcp:([$t1|to_entries[]|{key,value:(.value-$t0[.key])}]|from_entries),load:[$l0,$l1]}' <<<"$r" | tee -a "$WORK/cells.jsonl"
    [ "$via" != worker ] || [ "$(jq -r '.failed + ($thrown // 0)' --argjson thrown "$thrown" <<<"$r")" = 0 ] || bad=1
  done
done
stop_load
jq -sc 'def sum(v): [.[]|select(.via==v)] as $rows | if ($rows|length) == 0 then null else {n:([$rows[].n]|add),failed:([$rows[].failed]|add),thrown:([$rows[].thrown]|if any(.[]; .==null) then null else add end)} end;
  {worker:sum("worker"),tunnel:sum("tunnel"),direct:sum("direct")}' "$WORK/cells.jsonl" | tee "$WORK/total.json"
[ -z "$OUT" ] || cp "$WORK/head.json" "$WORK/cells.jsonl" "$WORK/total.json" "$OUT"/
finish "$bad"
