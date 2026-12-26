#!/usr/bin/env bash
# 手元（vite と Docker）だけ。No project の会話に本物のモデル（Haiku 5.5）で1文送り、Claude がどの repo を選んだかと、
# action-project をどう呼んだかを、1行の JSON で出す（docs/08 の「repo の選び方」、#9）。Anthropic に課金される。
#
#   AC_URL=http://localhost:5291 AC_SESSION=<名前> AC_PROFILE=<置き場> scripts/project-pick.sh '<文>' [証拠の置き場]
#
#   AC_PICK_SAME=1   いま開いている会話に続けて送る。戻した後の依頼を見るときに使う。付けなければ /action の「開く」から新しい下書きで送る
#   AC_PICK_KEEP=1   つなぎが starting になっても戻さない。付けなければ、対象の会話が起きる前に戻す
#   AC_PICK_LIMIT    ターンを待つ秒（既定 240）。過ぎたら待つのをやめ、timedOut を true にして出す
#
# 選び方だけを見るときは、先に台を1つ動かして枠を埋める（scripts/cloud.sh repo <試験用の repo>）。
# つなぎは link_container_limit で止まり、対象の会話は起きず、clone もしない。選んだ repo は link.repo に残る。
# 証拠の置き場には、返事、道具の呼び出し、発言ごとの記録を置く。非公開の repo の名前が入るので、公開の場所に貼らない
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"; . "$HERE/config.sh"; . "$HERE/on-exit.sh"
URL="${AC_URL:?手元の URL を AC_URL に入れる}"
SESSION="${AC_SESSION:-$ACTION_NAME-verify}"
export AGENT_BROWSER_PROFILE="${AC_PROFILE:-$HOME/.agent-browser/profiles/$ACTION_NAME-verify}"
MSG="${1:?送る文を渡す}"; OUT="${2:-$(mktemp -d)}"; LIMIT="${AC_PICK_LIMIT:-240}"
mkdir -p "$OUT"
on_exit 'true'

ab() { agent-browser --session "$SESSION" "$@"; }
js() { printf '%s' "$1" | ab eval --stdin; }
die() { echo "FAIL: $*" >&2; exit 1; }
now() { python3 -c 'import time; print(time.time())'; }
api() { curl -sS -m 20 -H "Origin: $URL" "$URL/action/api/$1"; }
seen() { js "(()=>{const b=[...document.querySelectorAll('button')];return JSON.stringify({path:location.pathname,busy:b.some(x=>x.ariaLabel==='Stop generation'),draft:!!document.querySelector('nav ol .lucide-message-square-dashed')})})()" | jq -r .; }

main=""
for c in $(docker ps --format '{{.Names}}' | grep -- "-$ACTION_CONTAINER-" | grep -v -- '-proxy$'); do
  if docker exec "$c" test -f /tmp/agent-cloud/projects.json 2>/dev/null; then main=$c; fi
done
[ -n "$main" ] || die "入口のコンテナが見つからない。scripts/cloud.sh start の後に流す"

if [ "${AC_PICK_SAME:-0}" != 1 ]; then
  ab open "$URL/action" >/dev/null; ab wait '#open:not([hidden])' >/dev/null || die "「開く」が出ない"
  ab click '#open' >/dev/null
  # 入力欄は、No project の印より先に出ることがある。印の前に送ると、前に開いた repo の会話になる（#9）
  ok=0
  for _ in $(seq 120); do s=$(seen) || s='{}'; [ "$(jq -r '.draft and (.path|test("/draft/"))' <<<"$s" 2>/dev/null)" = true ] && { ok=1; break; }; sleep 0.5; done
  [ "$ok" = 1 ] || die "No project の下書きが開かない"
fi

T0=$(now); AT=$(python3 -c "print(int($T0*1000))")
"$HERE/cloud.sh" send "$MSG" >/dev/null || die "送れない"
src=""
for _ in $(seq 60); do p=$(js location.pathname | jq -r .) || p=""; case "$p" in "" | / | */draft/*) ;; *) src=$p; break ;; esac; sleep 0.5; done
[ -n "$src" ] || die "送った会話の道が分からない"
thread=${src##*/}

busy=0; ended=""; reverted=false; cwd=""; timed=true
for ((i = 0; i < LIMIT * 2; i++)); do
  s=$(seen) || s='{}'
  l=$(api "links?thread=$thread" | jq -c '.link // {}') || l='{}'
  if [ -z "$cwd" ]; then
    cwd=$(docker exec "$main" sh -c 'for p in $(pgrep -x claude); do tr "\0" "\n" < /proc/$p/environ 2>/dev/null | grep -qx "T3CODE_THREAD_ID=$1" && readlink /proc/$p/cwd; done' sh "$thread" 2>/dev/null | head -1) || cwd=""
  fi
  if [ "${AC_PICK_KEEP:-0}" != 1 ] && [ "$reverted" = false ] && [ "$(jq -r '.state // ""' <<<"$l")" = starting ]; then
    curl -sS -m 60 -X POST -H "Origin: $URL" -H 'content-type: application/json' -d "$(jq -c '{id}' <<<"$l")" "$URL/action/api/links/revert" > "$OUT/revert.json" || die "戻せない"
    reverted=true
  fi
  # 画面が読めない回は、動いているとも終わったとも読まない
  b=$(jq -r 'if has("busy") then .busy else "unknown" end' <<<"$s") || b=unknown
  [ "$b" = true ] && busy=1
  if [ "$busy" = 1 ] && [ "$b" = false ]; then
    [ -n "$ended" ] || ended=$(now)
    # つなぎは、ターンの終わりの後に見えることがある。終わった後も14秒は読む
    if python3 -c "import sys,time; sys.exit(0 if time.time()-$ended > 14 else 1)"; then timed=false; break; fi
  fi
  sleep 0.5
done

link=$(api "links?thread=$thread") || die "つなぎが読めない"
printf '%s\n' "$link" > "$OUT/link.json"
hash=$(printf %s "$thread" | shasum -a 256 | cut -c1-32)
docker exec "$main" cat "/tmp/agent-cloud/project-turn/$hash.json" > "$OUT/turn.json" 2>/dev/null || echo '{}' > "$OUT/turn.json"
# Claude Code のプロセスを見られなかった回は、作業場所の名前の終わり（スレッドの id の終わりの8字。t3 v0.1.16）で探す
if [ -n "$cwd" ]; then dir="/home/node/.claude/projects/$(printf %s "$cwd" | sed 's/[^A-Za-z0-9]/-/g')"
else dir=$(docker exec -u node "$main" sh -c 'ls -d /home/node/.claude/projects/-home-node--t3-scratch-*-"$1"' sh "${thread: -8}" | head -1) || dir=""; fi
[ -n "$dir" ] || die "会話の記録の場所が分からない"
docker exec -u node "$main" sh -c 'cat "$(ls -t "$1"/*.jsonl | head -1)"' sh "$dir" > "$OUT/transcript.jsonl" || die "会話の記録が読めない"
js '(()=>{const a=[...document.querySelectorAll("[data-message-role=assistant]")];return a.length?a[a.length-1].innerText.trim():""})()' | jq -r . > "$OUT/reply.txt" || die "返事が読めない"
api status | jq -c --argjson at "$AT" '[.log[] | select(.at >= $at)]' > "$OUT/log.json" || die "記録が読めない"

jq -c -s '
  (map(.type == "user" and ((.message.content | type) == "string" or ((.message.content | type) == "array" and any(.message.content[]; .type == "text")))) | rindex(true)) as $k
  | .[($k // 0):][] | .message.content | arrays | .[]
  | if .type == "tool_use" then {id, call: (.input.command // .name)}
    elif .type == "tool_result" then {of: .tool_use_id, failed: (.is_error // false), result: ((.content | if type == "array" then (map(.text? // "") | join("")) else tostring end)[:400])}
    else empty end' "$OUT/transcript.jsonl" > "$OUT/calls.jsonl" || die "会話の記録の形が読めない"
calls=$(jq -c -s '
  (map(select(.of and .failed) | .of)) as $bad
  | map(select(.call)) as $c
  | def n(re): [$c[] | select(.call | test(re))] | length;
  { tools: ($c | length), find: n("action-project find"), start: n("action-project start"), again: n("action-project start.*--again"),
    refused: ([$c[] | select((.call | test("action-project start")) and (.id as $i | $bad | index($i)))] | length),
    readme: n("gh repo view|gh api"), create: n("gh repo create|git init|t3_project_create") }' "$OUT/calls.jsonl") || die "道具の呼び出しを数えられない"

jq -nc --arg source "$thread" --argjson t0 "$T0" --arg ended "$ended" --argjson timed "$timed" --argjson reverted "$reverted" --argjson calls "$calls" --slurpfile link "$OUT/link.json" --arg out "$OUT" \
  '{source: $source, turnSeconds: (if $ended == "" then null else ((($ended | tonumber) - $t0) * 10 | round / 10) end), timedOut: $timed, calls: $calls,
    link: ($link[0].link | if . then {id, state, repo, error: (.error.code // null)} else null end), revertedWhileStarting: $reverted, evidence: $out}'
finish
