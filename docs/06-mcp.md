# MCP から run を使い、画面の操作をする

`/api/runs` と同じ run を、リモートの MCP サーバ（Streamable HTTP）の道具として `https://<host>/api/mcp` に出す。claude.ai のコネクタ、スマホのアプリ、Claude Code からつなぐ。curl の API（docs/04）は変わらない。確かめ方は「実際に試した」「文書かソースで読んだ」「未確認」に分けて書く。

## 道具

| 名前 | 働き | 引数 |
| --- | --- | --- |
| `create_run` | issue を直して PR を出す run を並べ、すぐ返る | `url`（issue の URL）か、`repo` と `issue`。`source`、`model` は任意 |
| `list_runs` | 新しい順の一覧 | `repo`、`state`、`source`、`limit`（1〜100、既定20） |
| `get_run` | 1件。状態、PR の URL、スレッドの URL、失敗の理由 | `id` |
| `cancel_run` | 途中で止める | `id` |
| `list_sessions` | 過去のセッション（t3 のスレッド、docs/05）の一覧。最後に動いた順 | `repo`、`state`（docs/05 の状態）、`q`（題、ブランチ、repo、`#12` の形の番号）、`limit`（1〜100、既定20） |
| `get_session` | セッション1件と、それを起こした run のモデルとターン数 | `threadId` |
| `get_status` | コンテナの状態と次に止まる時刻、今月の時間、動いている run と順番待ちの数、Claude の利用上限が解ける時刻、既定のモデル。run の専用のコンテナが動いていれば、その数（`runContainers`） | なし |

`get_session` と `get_status` と `list_sessions` は読むだけで、コンテナを起こさない。返す項目は `lib/meta.ts` が許可した項目だけである。

- 会話の本文は返さない。`error` には、run が PR を出さずに終わったときの最後の返事の抜粋（伏せ字済み、800字まで）が入ることがある。`get_run` が前から返している値と同じである。needs-input で終わった run が聞いていたこと（`questions`、docs/04 の「聞かれたこと」）は、`get_run` と `list_runs` の `error` にだけ入り、この3つは返さない。`error` の文の言語は docs/04 と同じく `Accept-Language` で決まる
- 鍵、GitHub のトークンとアカウント名、API トークンの id、run に送った文（`text`）、コンテナの中のパス、DO のログは返さない
- モデルとターン数は run の記録にしか無い。画面から始めたセッションでは返さない。ターン数は、その run が送った数で、スレッド全体の数ではない
- 時刻は Unix のミリ秒である。`get_status` の止まる時刻は、手が止まってから、1回の上限、月の上限のうち早いものの目安である。ターンか run が動いている間は延び、run だけが起こしたコンテナは run が終わってから3分（画面の「コンテナの設定」で変えられる）で止まる

受け付ける条件と止める条件は docs/04 と同じである。断った理由は、HTTP の番号でなく道具の結果（`isError`）で返す。中身は docs/04 と同じ `error` と `code` である。

PR への続き（`pr`、`text`）は受けない。任意の文を full-access のスレッドへ送る口を増やすためである。

どの道具にも、説明と注釈（`readOnlyHint`、`destructiveHint` など）を付ける。`readOnlyHint` が `true` のものは読むだけである。`destructiveHint` が `true` のもの（`cancel_run`、`start_task_run`、`set_repo_env`、`delete_repo_env`）は、取り消せないことがある。

### 本人の接続にだけ出す道具

本人のログイン（claude.ai のコネクタ、OAuth で入る Claude Code）でつないだときだけ、次の5つも出す。API トークンでつないだ接続には出さず、名前を指定して呼んでも断る。

| 名前 | 働き | 引数 |
| --- | --- | --- |
| `start_task_run` | repo の `.action/tasks.json` に書いた命令の run を並べる（docs/04）。受け付けは `POST /api/runs` と同じ関数を通る | `repo`、`task`。`input`、`sha`、`source` は任意 |
| `list_repo_env` | repo ごとの環境変数の名前と保存した時刻、足りないと知らされた名前。値は返さない | `repo` は任意 |
| `set_repo_env` | 秘密でない値を保存する。`value` を省くと、持ち主が画面で値を入れる URL（`enterAt`）を返す | `repo`、`name`、`value`（任意） |
| `delete_repo_env` | 消す。`need: true` は、足りない名前の一覧から外すだけ | `repo`、`name`、`need` |
| `list_audit_log` | MCP の道具が変えたことの記録 | `limit`（1〜200、既定50） |

本人のログインでも、次の2つの要求には出さない。

- `Authorization: Bearer yon_…` を併せて送った要求
- action の中継の印（`x-action-gateway`）が付いた要求（下の「コンテナから届かないこと」）

### 秘密の値

秘密の値は、道具の引数で受けない。会話とモデルの記録に残るためである。

1. AI は `set_repo_env` を `value` なしで呼び、返った `enterAt` を持ち主に見せる
2. 持ち主が URL を開く。`/action` の環境変数の欄に repo と名前が入っているので、値を入れて保存する。URL には値を入れず、画面は URL の値を読まない
3. AI は `list_repo_env` で、名前が保存されたことを確かめる

`set_repo_env` は、名前か値が秘密と見えると、保存せずに `mcp_env_secret` と `enterAt` を返す。見分けは `lib/secret-values.ts` にある。名前に `KEY`、`TOKEN`、`SECRET`、`PASS`、`AUTH`、`DATABASE`、`WEBHOOK` などが入るもの、鍵とトークンの決まった形、利用者名の入った URL、長いばらばらの文字列を秘密とみなす。推定なので、見逃すことがある。秘密は値を渡さず、`enterAt` を使う。

`start_task_run` の `input` は、PR の番号のような短い値を渡すためのもので、秘密を渡さない（docs/04）。決まった形の鍵とトークン、利用者名の入った URL は `mcp_input_secret` で断る。ID や commit の SHA は通すので、長いばらばらの文字列は断らない。

値と `input` は、応答、変更の記録、ログ、エラーの文に出さない。

### 変更の記録

MCP の道具で変えたことを、Durable Object に新しい順で200件まで残す。1件は、時刻、接続（本人のログインは `oauth`、API トークンはその id）、クライアント（`User-Agent` の先頭の語）、道具の名前、repo、変数名か task 名と run の id である。値、`input`、メールアドレスは残さない。

`list_audit_log` は API トークンの id を返す。ほかの道具は返さないので、本人の接続だけに出す。

対象は `create_run`、`cancel_run`、`start_task_run`、`set_repo_env`、`delete_repo_env` で、API トークンの接続の `create_run` と `cancel_run` も残す。変えなかった呼び出しと、画面や `/api/runs` からの変更は残さない。設定のチャットの「変更の案」（docs/11）とは別のものである。

## 認証

`/api/mcp` だけを守る Access アプリを作り、その AUD を `access.mcpAud` に書く。書くまでは、`/api/mcp` は誰にでも 403 を返す。

| つなぐもの | 送るもの | 確かめる所 |
| --- | --- | --- |
| claude.ai、スマホ、OAuth で入る Claude Code | Access の Managed OAuth が出したトークン | Access が方針（本人のメール）と照らし、email の入った JWT を Worker に渡す。Worker は JWT の署名、発行元、aud、期限を見る |
| ヘッダを書く Claude Code | サービストークンの2つのヘッダと `Authorization: Bearer yon_…` | Access がサービストークンを見る。Worker は JWT と API トークンの両方を見る |

- OAuth の認可サーバは Cloudflare Access である。action はトークンを発行も保存もしない
- 本人の email が無い JWT（サービストークン）は、API トークンが無いか、消されていれば 401 にする
- `/api/mcp` は、このアプリの aud の JWT だけを受ける。このアプリの JWT は、ほかの道では 403 にする（`test/mcp.test.ts`）
- 本人のブラウザの Cookie でも Access は通る。別のサイトのページが送った要求は、Origin を見て 403 にする。Origin の無い要求は、MCP のクライアントなので通す
- `/api/mcp` の下の決めていない道は、t3 へ中継しない
- OAuth で作った run の `tokenId` は `oauth` になる
- ヘッダ方式の要求は、その API トークンの許す repo の中の run だけを作り、読み、止められる（docs/04）。一覧も範囲の中だけを返す。`list_sessions` と `get_session` も同じで、件数と repo の一覧も範囲の中だけで数える。GitHub の repo に結び付かないセッションは、`*` を許すトークンにだけ返す。`get_status` は repo の情報を持たないので、範囲で絞らない
- OAuth の要求は本人のログインなので、許す repo を持たず、全部の repo を扱える。MCP の道具は `text` を受けない

### つなぎ方

- claude.ai：Settings > Connectors で custom connector を足し、URL に `https://<host>/api/mcp` を入れて、接続してログインする。OAuth の client ID と secret は空にする
- Claude Code：次を流し、Claude Code の中で `/mcp` を開いてログインする

```sh
claude mcp add --transport http action https://<host>/api/mcp
```

ヘッダ方式（README）は API トークンの接続なので、管理の道具は出ない。

### ログインが続く期間

- access token は15分で切れる（本番で `expires_in=900` を確かめた）。切れたら、クライアントが refresh token で取り直す。そのとき Access は方針を確かめ直す
- ログインし直さずに使える長さは、refresh token の寿命で、Access アプリの Managed OAuth の grant session duration で決まる。切れると、ブラウザでログインし直す。[Managed OAuth](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/managed-oauth/)の文書は、CLI やエージェントには1〜2週間を勧めている（文書で読んだ）。既定の値は、その文書に書かれていない。導入ごとの設定の値は未確認である

### コンテナから届かないこと

コンテナの Claude Code、Codex、agy は、信用できない issue や PR の文を読む。そこから管理の道具に届く道を、次のように調べた。

| 道 | 結果 | 確かめ方 |
| --- | --- | --- |
| 自分のホストの `/api/mcp` へ直接 HTTPS | 認証が無いので Access が断る。Worker が受けて値を付けるのは GitHub と Anthropic と中継の架空のホストだけで、自分のホストへの通信は受けない | `test/mcp-container-reach.test.ts`、`test/egress.test.ts`。本番のコンテナからは未確認 |
| 自分の `/api/mcp` を外部の MCP（docs/07）に登録し、本人のログインを預ける | 塞いだ。公開先（`PUBLIC_ORIGIN`）と同じホストは、登録も、ログインも、中継もしない。中継と道具の一覧の読み取りには `x-action-gateway` を付け、`/api/mcp` はこの印のある要求に管理の道具を出さない。コンテナの要求のヘッダは転送しないので、コンテナからは外せない | 試験。Access が印のヘッダを Worker まで通すことは、本番で未確認 |
| コンテナの中で Claude.ai にログインし、claude.ai のコネクタを使う | Claude Code は `disableClaudeAiConnectors` でコネクタを読まない | 設定は試験。本物のログインでは未確認。ログインの値を読んで Anthropic の口を直接呼ぶ道は、塞いでいない（未確認） |
| コンテナの Claude Code で MCP の OAuth ログインをする（`claude mcp add` と `/mcp`） | 塞いだ。`managed-settings.json` の `deniedMcpServers` で、道が `/api/mcp` のサーバを使わせない。どのホストにも当たるので、道が `/api/mcp` の他のサービスは、画面から登録して中継で使う | Claude Code 2.1.358 に同じ値を利用者の設定で渡し、`claude mcp add` が断ることを確かめた。コンテナの中では未確認 |
| curl などで OAuth を手で行う、`cloudflared access login`、Codex と agy の MCP の設定 | **塞いでいない。** 持ち主が、コンテナから出た URL を開いて Access で許可すると、トークンがコンテナに入る | コードと文書を読んだ。実際には試していない |

最後の道は、持ち主がコンテナから出た認可の URL を開かないことで防ぐ。コードで塞ぐには、コンテナから自分のホストへの通信を Worker で受けて断る方法がある。コンテナから `/api/runs` を呼ぶ使い方にも影響し、本番でしか確かめられないので、入れていない。

別のホスト名（独自ドメインと別に開いた口など）で自分の `/api/mcp` を中継に登録した場合は、印があるので管理の道具は出ない。run と読むだけの道具は、本人の範囲（全部の repo）でコンテナから届く。この道は、管理の道具を足す前からある。

### 画面の操作と道具の対応

`/action` と `routes/action/**` でできる操作の一覧である。「後で足す」は、同じ台帳の関数を道具にする。

| 画面の操作 | MCP の道具 |
| --- | --- |
| コンテナの状態、次に止まる時刻、今月の時間 | もうある（`get_status`） |
| 鍵とトークンの保存の有無、repo を開く状況、退避の時刻、メモリ | 後で足す（値は返さない） |
| コンテナの起動、停止 | 後で足す |
| 止まった台の状態を読む、起こす | 後で足す |
| 履歴の一覧、1件を読む | もうある（`list_sessions`、`get_session`） |
| 履歴の会話を開く（台を起こす） | 後で足す |
| 会話のつなぎを読む、元に戻す（`/action/links/:id`） | 後で足す |
| run を作る、一覧、読む、止める（`/api/runs`） | もうある |
| 決まった命令の run を始める（`/api/runs`） | この PR で足した（`start_task_run`） |
| 決まった命令の run の出力を読む（`/action/runs/:id`） | 後で足す（いまの `get_run` は状態と終了コードまで） |
| 環境変数の一覧、保存、削除、足りない名前を外す | この PR で足した。秘密の値の入力は画面の欄 |
| MCP の道具の変更の記録 | この PR で足した（`list_audit_log`） |
| 既定のモデルを読む | もうある（`get_status`） |
| 既定のモデルを変える | 後で足す |
| コンテナの設定を読む、変える、設定ファイルの値に戻す | 後で足す |
| GitHub の repo の一覧、repo を開く | 後で足す |
| GitHub のトークンの既定を替える、消す | 後で足す |
| GitHub のトークンを保存する | 足さない。値が秘密なので、画面の欄を開く URL を返す道具を後で足す |
| Claude の鍵を消す | 後で足す |
| Claude の鍵を保存する | 足さない。値が秘密なので、同じく URL を返す |
| 外部の MCP の一覧と呼び出しの記録、許す道具と run の設定、削除 | 後で足す。許す道具を増やすと、コンテナにできることが広がる |
| 外部の MCP をトークンで登録する | 足さない。値が秘密なので、URL を返す |
| 外部の MCP に OAuth でつなぐ、client の ID と secret を貼る | 足さない。本人のブラウザの同意と Cookie が要り、secret は秘密である |
| API トークンの一覧、削除 | 後で足す |
| API トークンを作る | 足さない。値が応答に出る。AI が自分の接続を増やせる |
| API トークンの範囲を変える | 足さない。コンテナの外の呼び手の権限を、AI が広げられる |
| 設定のチャットを開く、t3 の画面を開く | 足さない。画面を開くだけの操作である |
| 設定のチャットの変更の案を読む | 後で足す |
| 変更の案を承認する、却下する | 足さない。本人が画面で決めるためのものである（docs/11） |

### Managed OAuth を選んだ理由

もう1つの候補は `@cloudflare/workers-oauth-provider` だった。claude.ai のサーバは Access のログインを通れないので、こちらを使うには、MCP、トークン、登録の道を Access の Bypass で誰にでも開け、ログインと同意の画面と KV を自分で持つことになる。Managed OAuth なら、今の Access の方針（本人だけ）のまま OAuth 2.0 の認可サーバになる（[Managed OAuth](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/managed-oauth/)、文書で読んだ）。

Managed OAuth は、`/api/mcp` のアプリだけで有効にする。有効にすると未認証の応答が 401 に変わるので、画面と `/api/runs` のアプリには付けない。

### 認可サーバの探し方

認証の無い要求には、Access が 401 と `WWW-Authenticate: Bearer … resource_metadata="https://<host>/.well-known/cloudflare-access-protected-resource/api/mcp"` を返す。クライアントはこの URL から認可サーバ（`https://<team>.cloudflareaccess.com`）と登録（Dynamic Client Registration）の口をたどる。

RFC 9728 の既定の置き場 `/.well-known/oauth-protected-resource/api/mcp` は、ホスト全体のアプリの裏にあり、ログインへの 302 になる。`WWW-Authenticate` を読まずに既定の置き場だけを見るクライアントは、つながらない。

## 作りの選び方

公式の SDK の v2（`@modelcontextprotocol/server`）の `createMcpHandler` を使う。要求ごとにサーバを作って答え、セッションを持たない。2026-07-28 と 2025年の版のどちらのクライアントにも答える。変更の通知を待つ購読は、開いたままの接続になるので受けない。`agents` の同じ名前の道具もこの SDK を包んだもので、依存が多い。

## 本番で確かめたこと

2026-12-16 に、持ち主の本番で1回ずつ試した。試験の API トークンと OAuth のトークンは、終わった後に消した。

| 確かめたこと | 結果 |
| --- | --- |
| 認証なし、yon_ だけ | Access が 401 と `resource_metadata` を返す |
| サービストークンだけ、知らない yon_ | Worker が 401 と `resource_metadata` を返す。Access は Worker の 401 を書き換えない |
| ヘッダ方式 | Claude Code 2.1.348 の `claude mcp get` が `✔ Connected`。`claude -p` が `list_runs` を呼び、run を2件返した |
| OAuth | 登録（201）、Access のログインと同意、PKCE 付きの交換（200、期限900秒、refresh_token あり）まで通った。そのトークンだけで4つの道具に届いた |
| 断る道具 | 無い issue の `create_run`、終わった run の `cancel_run`、PR の URL は、理由を `isError` で返した |
| OAuth のトークンで、ほかの道 | `/action/api/status` と `/` は 302、`/api/runs` は 403 |
| 登録できる戻り先 | claude.ai と claude.com の `/api/mcp/auth_callback` は 201。許していない戻り先は 400（`invalid_redirect_uri`） |
| 消した yon_、取り消した OAuth のトークン | どちらも 401 |

まだ確かめていないこと

- claude.ai とスマホのアプリから実際につなぐこと。本人のログインが要る
- 本人の接続にだけ出す5つの道具は、本番で呼んでいない。手元の `DEV_NO_AUTH` は本人とみなさないので、`vite` でも出ない。試験は `test/mcp.test.ts` と `test/isolated/mcp-admin-flow.ts` にある
- MCP の `create_run` から PR ができるまで。受け付けた後の流れは `/api/runs` と同じ関数を通る
