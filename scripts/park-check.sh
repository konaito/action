#!/usr/bin/env bash
# 動いていない repo を main の退避から分けて置く流れ（docs/05-history.md、#3）を、手元の Worker、Durable Object、コンテナ、R2 で最初から最後まで確かめる。
# main に clone、worktree、会話を作り、会話の時刻を15日前に書き換えてから止める。分けて置かれること、起こし直すとホームに無いこと、
# 置き先に物があるときに断ること、止まっているときに履歴の行を押すと元どおりに戻って T3 Code のその会話へ移ること、同じ会話に続きを送れることを見る。
# モデルは偽の Messages API（scripts/fake-model.ts）なので、鍵は要らず、課金もされない。
#
#   AC_URL=http://localhost:5291 scripts/park-check.sh [記録の置き場]
#
# 履歴が空の手元の状態から始める。前の回の会話や分けて置いた物が残っていると、件数の期待が合わないので、始める前に止まる。
# そのときは vite を止め、.void/v3 を消して、起こし直してから流す。
# 始める前に全部のコンテナを止め、終わったらコンテナを止める。1つでも外れたら終了コード 1
set -euo pipefail
cd "$(dirname "$0")/.."
. scripts/on-exit.sh
URL="${AC_URL:-http://localhost:5291}"
case "$URL" in http://localhost:*|http://127.0.0.1:*) ;; *) echo "AC_URL は手元（http://localhost:<port>）にしてください: $URL" >&2; exit 2 ;; esac
OUT="${1:-}"
NAME="$(node -e 'try{console.log(require("./action.config.json").name)}catch{console.log("action")}')"
W=$(mktemp -d); MODEL_PID=""; M=""; B="action-park-$$"
HOME_IN=/home/node
ROOT="$HOME_IN/work/octo/park-check"
TREE="$HOME_IN/.t3/worktrees/park-check/a"
DB="$HOME_IN/.t3/userdata/statev2.sqlite"

api() { curl -sS -X "$1" "$URL/action/api/$2" -H "origin: $URL" -H 'content-type: application/json' -H 'accept-language: en' ${3:+--data-binary "$3"}; }
cleanup() {
  [ -z "$MODEL_PID" ] || kill "$MODEL_PID" 2>/dev/null || true
  agent-browser --session "$B" close >/dev/null 2>&1 || true
  api POST stop >/dev/null 2>&1 || true
  if [ -n "$OUT" ]; then mkdir -p "$OUT" && cp "$W"/*.json "$W"/*.txt "$W"/*.log "$W"/*.png "$OUT"/ 2>/dev/null || true; fi
  rm -rf "$W"
}
on_exit cleanup
bad=0
check() { # <名前> <実際> <期待>
  if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "NG   $1"; echo "       実際: ${2:0:400}"; echo "       期待: ${3:0:400}"; bad=1; fi
}
containers() { docker ps --format '{{.Names}}' | grep -E "^workerd-[0-9a-f]+-${NAME}-[A-Za-z]+Sandbox-[0-9a-f]+$" || true; }
wait_for() { # <名前> <秒> <条件の命令...>
  local i what=$1 sec=$2; shift 2
  for ((i = 0; i < sec; i += 2)); do "$@" && return 0; sleep 2; done
  echo "待っても来ない: $what" >&2; api GET status | jq -c '{phase,lastError,log:.log[0:6]}' >&2; exit 2
}
main_is() { [ "$(api GET status | jq -r .phase)" = "$1" ]; }
ex() { docker exec -u node "$M" sh -c "$1"; }
start_main() {
  api POST start >/dev/null; wait_for "main が起きる" 300 main_is running
  M="$(containers | head -1)"
  [ "$(containers | wc -l | tr -d ' ')" = 1 ] || { echo "コンテナが1台でない: $(containers | tr '\n' ' ')" >&2; exit 2; }
}
stop_main() { api POST stop >/dev/null; wait_for "main が止まる" 300 main_is stopped; }
events() { api GET status | jq -c --arg e "$1" '[.log[]|select(.event==$e)]'; }
row() { api GET "history?limit=500" | jq -c --arg t "$T" '.sessions[]|select(.threadId==$t)'; }
# 分かれなかったときに、どの条件で止まったかを読めるよう、できごとの全部と履歴の行を残す
snap() { api GET status | jq -c '{phase,lastError,log}' >"$W/status-$1.json"; row >"$W/row-$1.json" || true; }
# 分けて置く物の中身。ファイルの道、種類、権限、中身のハッシュ。git の index は stat の時刻を持つので、git の状態は別に見る
manifest() {
  ex "cd ~ && for p in work/octo/park-check .t3/worktrees/park-check/a .claude/projects/-home-node-work-octo-park-check .claude/projects/-home-node--t3-worktrees-park-check-a; do
        [ -e \"\$p\" ] || { echo \"無い \$p\"; continue; }
        find \"\$p\" \\( -type f -o -type l \\) ! -name index -printf '%y %m %p\\n' | sort
        find \"\$p\" -type f ! -name index -print0 | sort -z | xargs -0 sha256sum
        find \"\$p\" -type f -name '*.jsonl' -print0 | sort -z | xargs -0 -r wc -l
      done"
}
git_state() { ex "git -C $ROOT status --porcelain | tr '\n' ';'; echo -n ' | '; git -C $TREE status --porcelain | tr '\n' ';'; echo -n ' | '; git -C $TREE log --oneline -1 --format=%s; cat $TREE/.env"; }
present() { ex "for p in $ROOT $TREE ~/.claude/projects/-home-node-work-octo-park-check ~/.claude/projects/-home-node--t3-worktrees-park-check-a ~/work/octo/park-keep; do [ -e \"\$p\" ] && echo -n 1 || echo -n 0; done"; }
records() { ex "find ~/.claude/projects/-home-node-work-octo-park-check -name '*.jsonl' | wc -l | tr -d ' '"; }
record_lines() { ex "cat ~/.claude/projects/-home-node-work-octo-park-check/*.jsonl | wc -l | tr -d ' '"; }
status_of() { ex "t3 thread show '$T' --json" | jq -r '.thread.status'; }
ab() { agent-browser --session "$B" --args "--lang=en-US,--accept-lang=en-US" "$@" 2>/dev/null; }
# 履歴の行の data-parked。画面は一覧を自分で読み込むので、行が出るまで待つ
shown() {
  local i v
  ab open "$URL/action" >/dev/null
  for ((i = 0; i < 40; i++)); do
    v="$(printf '%s' "(() => { const li = document.querySelector('#history-list li[data-thread=\"$T\"]'); return li ? (li.dataset.parked ?? 'none') + ' / ' + [...li.querySelectorAll('small')].length : '' })()" | ab eval --stdin | jq -r .)" || v=""
    [ -n "$v" ] && break; sleep 0.5
  done
  [ -z "${1:-}" ] || ab screenshot "$W/$1.png" >/dev/null || true
  echo "${v%% / *}"
}
# 画面の今の場所、main の状態、履歴のエラーの欄が出ているか、その行の印
screen() {
  printf '%s' "(() => JSON.stringify({ path: location.pathname, phase: document.querySelector('main')?.dataset.phase ?? null, error: document.getElementById('history-error')?.hidden === false, parked: document.querySelector('#history-list li[data-thread=\"$T\"]')?.dataset.parked ?? null }))()" | ab eval --stdin | jq -r . || true
}

echo "## 止めてから起こす"
stop_main
had="$(api GET "history?limit=1" | jq -r .total)"
[ "$had" = 0 ] || { echo "履歴が空でない（${had:-読めない}）。vite を止め、.void/v3 を消して、起こし直してから流す" >&2; exit 2; }
start_main
check "main が1台で動いている" "$(api GET status | jq -r .phase)" running

echo "## clone、worktree、会話を作る（偽のモデル）"
PORT=$(bun -e 'const s = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } }); console.log(s.port); s.stop(true)')
bun scripts/fake-model.ts "$PORT" 1 >"$W/model.log" 2>&1 &
MODEL_PID=$!; disown
for _ in $(seq 40); do grep -qs ready "$W/model.log" && break; sleep 0.25; done
grep -qs ready "$W/model.log" || { echo "偽のモデルが起きない" >&2; exit 2; }
ex "node -e '
  const fs = require(\"fs\"), f = process.env.HOME + \"/.claude/settings.json\";
  let s = {}; try { s = JSON.parse(fs.readFileSync(f, \"utf8\")); } catch (e) { if (e.code !== \"ENOENT\") throw e; }
  fs.mkdirSync(process.env.HOME + \"/.claude\", { recursive: true });
  fs.writeFileSync(f, JSON.stringify({ ...s, env: { ...s.env, ANTHROPIC_BASE_URL: \"http://host.docker.internal:$PORT\", ANTHROPIC_API_KEY: \"fake\", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: \"1\" } }));
'"
ex "set -e; cd ~; rm -rf srv/park-check.git src-park work/octo/park-check work/octo/park-keep .t3/worktrees/park-check
  mkdir -p src-park srv work/octo && cd src-park && git init -q -b main && echo '# park-check' > README.md && printf '.env\n' > .gitignore
  git add -A && git -c user.name=t -c user.email=t@example.com commit -qm init
  cd ~ && git clone -q --bare src-park srv/park-check.git && git clone -q srv/park-check.git work/octo/park-check && git clone -q srv/park-check.git work/octo/park-keep && rm -rf src-park
  git -C $ROOT worktree add -q $TREE -b action/a origin/main
  cd $TREE && echo changed >> README.md && echo note > note.txt && git add note.txt && git -c user.name=t -c user.email=t@example.com commit -qm local && printf 'KEY=example\n' > .env
  mkdir -p ~/.claude/projects/-home-node--t3-worktrees-park-check-a && echo '{\"type\":\"summary\"}' > ~/.claude/projects/-home-node--t3-worktrees-park-check-a/planted.jsonl
  t3 project add $ROOT >/dev/null; t3 project add ~/work/octo/park-keep >/dev/null"
T="$(ex "cd ~ && timeout 200 t3 thread start $ROOT 'Reply only: ok' --title 'park check' --provider claudeAgent --model claude-haiku-5-5 --wait --json" | tail -1 | jq -r .threadId)"
[ -n "$T" ] && [ "$T" != null ] || { echo "会話を作れない" >&2; exit 2; }
check "会話が終わっている" "$(status_of)" completed
check "Claude Code の記録が1つできた" "$(records)" 1

echo "## 止めて起こしてから、分ける前の中身を控える"
# T3 Code を止めると、Claude Code が記録に最後の行を書き足す。動いている間に控えた中身は、止めた後にまとめた物と合わない
stop_main
start_main
check "14日たっていない repo は分けない" "$(events repo-parked | jq -c '[.[].repo]')" '[]'
manifest >"$W/before.txt"
git_state >"$W/git-before.txt"
check "分ける前は、clone、worktree、記録2つ、残す clone がある" "$(present)" 11111

echo "## 時刻を15日前に書き換え、止める"
# t3 0.1.16 が MCP で返す updatedAt は、列の updated_at でなく payload_json の中の値である。両方を書き換える
OLD="$(node -e 'console.log(new Date(Date.now() - 15 * 86400000).toISOString())')"
ex "node -e '
  const { DatabaseSync } = require(\"node:sqlite\");
  const db = new DatabaseSync(\"$DB\", { timeout: 5000 });
  const r = db.prepare(\"UPDATE orchestration_v2_projection_threads SET updated_at = ?, payload_json = json_set(payload_json, \x27$.updatedAt\x27, ?) WHERE thread_id = ?\").run(\"$OLD\", \"$OLD\", \"$T\");
  db.close(); console.log(r.changes);
'" >"$W/aged.txt"
check "会話の行を1つ書き換えた" "$(cat "$W/aged.txt")" 1
stop_main
snap stop-1
if [ "$(events repo-parked | jq length)" = 0 ]; then
  echo "     t3 が古い時刻を返す前に止まった。起こし直して、もう一度止める"
  start_main; stop_main
  snap stop-2
fi
api GET status | jq -c '[.log[]|select(.event|startswith("repo-"))]' >"$W/events.json"
parked="$(events repo-parked)"
check "octo/park-check を分けて置いた" "$(jq -c '[.[].repo]' <<<"$parked")" '["octo/park-check"]'
if [ "$bad" = 1 ]; then
  echo "     分かれなかった。候補の数: $(events repo-park-checked | jq -c '.[0]|{projects,held,idle,waiting}')  履歴の行: $(row | jq -c '{status,updatedAt,settledAt}')  読めなかった見回り: $(events history-sync-failed | jq length)"
  echo "外れがある"; finish 1
fi
check "残す clone は分けない" "$(api GET status | jq -c '[.log[]|select(.event|startswith("repo-park"))|select(.repo=="octo/park-keep")|.event]')" '[]'
echo "     かかった時間: $(jq -c '.[0]|{size,bytes,packMs,putMs,verifyMs,dropMs}' <<<"$parked")"
check "履歴の行に、分けて置いた印が付く" "$(row | jq -c .parked)" '{"error":null}'
check "止まっている間の画面の行に、分けて置いた印が出る" "$(shown parked-stopped)" true

echo "## 起こし直すと、ホームに無い"
start_main
check "clone、worktree、記録2つが無く、残す clone はある" "$(present)" 00001
check "起動は分けて置いた物に触らない" "$(api GET status | jq -c '[.log[]|select(.event=="repo-unparked" or .event=="repo-park-redone" or .event=="repo-park-discarded")]')" '[]'
check "t3 の一覧には、会話が残っている" "$(status_of)" completed

echo "## 分けて置いた間に、T3 Code の画面でその会話を開く"
TP="$(row | jq -r .threadPath)"
ab open "$URL$TP" >/dev/null
for _ in $(seq 60); do
  said="$(printf '%s' "JSON.stringify([...document.querySelectorAll('[data-user-message-bubble]')].some((b) => b.textContent.includes('Reply only: ok')))" | ab eval --stdin | jq -r .)" || said=""
  [ "$said" = true ] && break; sleep 2
done
ab screenshot "$W/t3-parked.png" >/dev/null || true
check "T3 Code の画面には、前の会話の文が出る" "$said" true
check "開いただけでは戻らない" "$(present)" 00001

echo "## 置き先に物があると、戻さずに断る"
ex "mkdir -p $ROOT && echo other > $ROOT/other.txt"
api POST history/open "{\"threadId\":\"$T\"}" >"$W/refused.json"
check "開くと、理由を返す" "$(jq -c '{ok,code}' "$W/refused.json")" '{"ok":false,"code":"parked_exists"}'
check "置いてあった物はそのまま" "$(ex "cat $ROOT/other.txt; ls $ROOT | wc -l | tr -d ' '")" "other
1"
check "履歴の行に、戻せなかった理由が出る" "$(row | jq -r '.parked.error != null')" true
check "画面の行に、戻せなかった印が出る" "$(shown parked-failed)" failed

echo "## 止まっているときに画面の行を押す。起動が戻せなければ、t3 へ移らずに理由を出す"
stop_main
check "置き先に物がある間は、もう一度は分けない" "$(events repo-parked | jq length)" 1
check "止まっている間も、行に戻せなかった印が出る" "$(shown)" failed
ab click "#history-list li[data-thread=\"$T\"] button.session" >/dev/null
for _ in $(seq 150); do seen="$(screen)"; [ "$(jq -r '.path + " " + (.phase // "") + " " + (.error|tostring)' <<<"$seen" 2>/dev/null)" = "/action running true" ] && break; [ "$(jq -r .path <<<"$seen" 2>/dev/null)" = /action ] || break; sleep 2; done
ab screenshot "$W/parked-boot-failed.png" >/dev/null || true
check "起動した後も /action にいて、エラーの欄と行の印が出る" "$seen" '{"path":"/action","phase":"running","error":true,"parked":"failed"}'
M="$(containers | head -1)"
check "起動は、置いてあった物を上書きしない" "$(ex "cat $ROOT/other.txt; ls $ROOT | wc -l | tr -d ' '")" "other
1"
check "起動が戻せなかった記録が残る" "$(events repo-unpark-failed | jq -c '[.[].repo]|unique')" '["octo/park-check"]'
ex "rm -rf $ROOT"

echo "## 止まっているときに画面の行を押す。起動が戻し、T3 Code のその会話へ移る"
stop_main
check "止まっている間も、行に戻せなかった印が残る" "$(shown)" failed
ab click "#history-list li[data-thread=\"$T\"] button.session" >/dev/null
for _ in $(seq 150); do
  went="$(printf '%s' "JSON.stringify({ thread: decodeURIComponent(location.pathname).includes('$T'), said: [...document.querySelectorAll('[data-user-message-bubble]')].some((b) => b.textContent.includes('Reply only: ok')) })" | ab eval --stdin | jq -r .)" || went=""
  [ "$went" = '{"thread":true,"said":true}' ] && break; sleep 2
done
ab screenshot "$W/t3-restored.png" >/dev/null || true
# macOS の bash 3.2 は、命令の引数に置いた "$( )" の中の { } を brace expansion する。先に変数に入れる
at="$(printf '%s' "JSON.stringify({ path: decodeURIComponent(location.pathname).replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '<id>'), sameAsHistory: decodeURIComponent(location.pathname) === decodeURIComponent('$TP') })" | ab eval --stdin | jq -r .)" || at=""
echo "     移った先: $at"
check "起動の後に T3 Code のその会話へ移り、前の会話の文が出る" "$went" '{"thread":true,"said":true}'
M="$(containers | head -1)"
check "戻した記録が残る" "$(events repo-unparked | jq -c '[.[].repo]')" '["octo/park-check"]'
check "clone、worktree、記録2つが戻った" "$(present)" 11111
manifest >"$W/after.txt"
git_state >"$W/git-after.txt"
check "ファイルの道、権限、中身が、分ける前と同じ" "$(diff "$W/before.txt" "$W/after.txt" | head -20)" ""
check "git の状態（変更、コミット、無視されたファイル）が、分ける前と同じ" "$(cat "$W/git-after.txt")" "$(cat "$W/git-before.txt")"
check "履歴の行から、分けて置いた印が消える" "$(row | jq -c '.parked // null')" null
check "画面の行からも消える" "$(shown restored)" none

echo "## 動いているときの「開く」は、戻した repo をそのまま開く"
api POST history/open "{\"threadId\":\"$T\"}" >"$W/opened.json"
check "開ける" "$(jq -r .ok "$W/opened.json")" true
check "もう一度は戻さない" "$(events repo-unparked | jq length)" 1

echo "## 同じ会話に続きを送る"
lines="$(record_lines)"
ex "cd ~ && timeout 150 t3 thread send '$T' 'Reply only: again' --json 2>&1 | tail -c 600" >"$W/send.txt" || true
for _ in $(seq 60); do [ "$(record_lines)" -gt "$lines" ] && [ "$(status_of)" = completed ] && break; sleep 2; done
check "続きが終わった" "$(status_of)" completed
check "t3 は送信を断っていない" "$(grep -c "Couldn't recreate\|failed to open" "$W/send.txt" || true)" 0
check "Claude Code の記録のファイルは増えない（新しいセッションに切り替えていない）" "$(records)" 1
check "同じ記録に行が足される" "$([ "$(record_lines)" -gt "$lines" ] && echo true || echo "$lines → $(record_lines)")" true

echo "## 止めて起こしても、戻した物が残る"
stop_main
check "戻した repo を、もう一度は分けない" "$(events repo-parked | jq length)" 1
start_main
check "clone、worktree、記録2つがある" "$(present)" 11111
check "起動は、戻した repo を外さない" "$(events repo-park-redone | jq length)" 0

[ "$bad" = 0 ] && echo "全部通った" || echo "外れがある"
finish "$bad"
