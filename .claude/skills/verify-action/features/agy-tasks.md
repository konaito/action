# 定時の task が使う agy

仕組みは docs/09-codex-agy.md の「定時のrunでagyを使う」。

## Sub-features
- `agy.tasks` があるときだけ、`/action` に「task が使う agy のログイン」の欄が出る
- 「ログインのコンテナを開く」で、そのリポジトリの専用の台が起き、t3 の画面に移る。Providers は Antigravity が有効で、Codex は無効
- 「保存して止める」で止まる。ログインしていなければ退避を作らず、台帳の記録は `agy-not-signed-in`
- ログインの前の task の run は、命令を起こさずに `auth` で失敗する

## Driving it

### 手元
- `.env` に `AGY_TASKS=example-owner/example-repo:agy-check` を足してから vite を起こす。ログインはしない。課金されない
- 画面は、`#agy-section` の `data-count`、`#agy-list li` の `data-repo` と `data-phase`、`button[data-action]`（`open`、`stop`）、`#agy-error` で見る
- 状態は `GET /action/api/agy` でも読める
- 本物の agy がログインを使えることは `scripts/agy-login-check.sh [イメージ]`。Docker だけで、ネットもアカウントも要らない
