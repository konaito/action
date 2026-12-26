# 動いていない repo を分けて置く

台本は `scripts/park-check.sh`。仕組みは `docs/05-history.md` の「動いていない repo を分けて置く」にある。手元の Worker、Durable Object、コンテナ、R2 だけで動き、Cloudflare にも Anthropic にも触らない。モデルは偽物なので、鍵は要らず、課金もされない。

## 前に要るもの

- Docker と `agent-browser`
- 手元で動いている action（SKILL.md の Launch の「手元」）。`action.config.json` があれば、その `name` のコンテナだけを見る
- 履歴が空の手元の状態。台本は、始める前に `main` を止め、履歴に会話が1つでもあれば、そこで止まる。そのときは `vite` を止め、`.void/v3` を消して、起こし直す

## 手順

```sh
AC_URL=http://localhost:5291 scripts/park-check.sh <記録の置き場>
```

台本は、`main` に clone、worktree、会話を1つ作り、1回止めて起こしてから、T3 Code の DB にあるその会話の時刻を15日前に書き換えて止める。先に止めて起こすのは、T3 Code を止めたときに Claude Code が記録に最後の行を書き足すためである。動いている間に控えた中身は、止めた後にまとめた物と合わない。t3 0.1.16 が MCP で返す `updatedAt` は、表の列でなく `payload_json` の中の値なので、両方を書き換える。動いている T3 Code は古い時刻をすぐには返さないことがある。そのときは、台本が起こし直してもう一度止める。

| 確かめること | 終わったと言える状態 |
| --- | --- |
| 止める途中に分けて置く | `status` の `log` に `repo-parked` が1件。残す clone には `repo-park-*` が無い |
| 止まっている間の履歴 | API の行に `parked`、画面の行に `data-parked="true"` |
| 起こし直した後のホーム | clone、worktree、記録2つが無く、残す clone はある。T3 Code の一覧には会話が残る |
| 分けて置いた間に、T3 Code の画面でその会話を開く | 前の会話の文（`[data-user-message-bubble]`）が出る。開いただけではホームに戻らない |
| 置き先に物があるときの「開く」 | API が 409 と `parked_exists`。置いてあった物は変わらない。画面の行は `data-parked="failed"` |
| 止まっているときに画面の行を押し、起動が戻せなかった | 起動した後も `/action` にいて、`#history-error` が出ている。T3 Code の画面へ移らない |
| 止まっているときに画面の行を押し、起動が戻した | 起動の後に T3 Code のその会話の道へ移り、前の会話の文が出る。ファイルの道、権限、中身のハッシュ、git の状態が、分ける前と同じ。行から `data-parked` が消える |
| 同じ会話に続きを送る | 続きが `completed`。Claude Code の記録のファイルは増えず、同じファイルに行が足される |
| 止めて起こした後 | 戻した repo は分け直されず、ホームに残る |

最後の行が「全部通った」で、終了コードが0なら終わりである。分かれなかったときは、台本が `repo-park-checked` の数（`projects`、`idle`）と履歴の行の時刻を出して、そこで止まる。`repo-park-checked` の行が無ければ（台本は、数を `null` と出す）t3 のプロジェクトの根が控えに入っておらず、`idle` が0なら時刻が古くなっていない。

コンテナの中の台本（`container/park.mjs`）だけを見るときは、`bun test test/state-park.test.ts` を流す。chmod 000 の試験は GNU tar が要るので、macOS では飛ばされ、CI（Linux）で流れる。

## 証拠

記録の置き場に、止めるたびの `status-*.json` と `row-*.json`、分ける前と戻した後の一覧（`before.txt`、`after.txt`）、画面の写真（`parked-stopped.png`、`t3-parked.png`、`parked-failed.png`、`parked-boot-failed.png`、`t3-restored.png`、`restored.png`）が残る。

## 片付け

台本が、終わるときに `main` を止める。手元の `vite` は自分で止める（SKILL.md の Cleanup）。手元の R2 と Durable Object の中身（`.void/v3`）には、試しの repo と会話が残る。次に流す前に、`.void/v3` を消す。
