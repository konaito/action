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

どの道具にも、説明と注釈（`readOnlyHint`、`destructiveHint` など）を付ける。`readOnlyHint` が `true` のものは読むだけである。`destructiveHint` が `true` のものは、取り消せないことがある。

### 本人の接続にだけ出す道具

本人のログイン（claude.ai のコネクタ、OAuth で入る Claude Code）でつないだときだけ、次の群の道具も出す。API トークンでつないだ接続には出さず、名前を指定して呼んでも断る。読むだけの道具も同じである。

#### task の run

| 名前 | 働き | 引数 |
| --- | --- | --- |
| `start_task_run` | repo の `.action/tasks.json` に書いた命令の run を並べる（docs/04）。受け付けは `POST /api/runs` と同じ関数を通る | `repo`、`task`。`input`、`sha`、`source` は任意 |
| `get_run_output` | 終わった task の run の出力の末尾を読む（下の「run の出力」） | `id`。`maxBytes`（1〜16384、既定4096）は任意 |

#### 環境変数

| 名前 | 働き | 引数 |
| --- | --- | --- |
| `list_repo_env` | repo ごとの環境変数の名前と保存した時刻、足りないと知らされた名前。値は返さない | `repo` は任意 |
| `set_repo_env` | 秘密でない値を保存する。`value` を省くと、持ち主が画面で値を入れる URL（`enterAt`）を返す | `repo`、`name`、`value`（任意） |
| `delete_repo_env` | 消す。`need: true` は、足りない名前の一覧から外すだけ | `repo`、`name`、`need` |

#### 変更の記録を読む

| 名前 | 働き | 引数 |
| --- | --- | --- |
| `list_audit_log` | MCP の道具が変えたことの記録 | `limit`（1〜200、既定50） |

#### コンテナ

| 名前 | 働き | 引数 |
| --- | --- | --- |
| `list_containers` | `main`（状態、最後に止まった理由、最後のエラー、起動の段の時間）と、別の台（environmentId、repo、起動中と数えているか）の一覧。起動中のものが先 | `limit`（1〜100、既定50）は任意 |
| `get_container` | environmentId の台の状態と最後のエラー。台は起こさない | `environmentId` |
| `get_container_metrics` | `main` のメモリ、CPU、大きいプロセス、ターンの数。止まっていれば `not_running` | なし |
| `start_container` | `main` を起こす。`environmentId` を渡すと、その会話の台を起こす。受け付けた時点で返る | `environmentId` は任意 |
| `stop_containers` | 全部の台を、保存して止める。動いている run と順番待ちの run は失敗になる | なし |
| `get_container_settings` | 効いている上限、設定ファイルの値、保存した項目、範囲、台の大きさと単価 | なし |
| `set_container_settings` | 渡した項目だけを下げる。`null` の項目は設定ファイルの値に戻す。上がる変更は断る | `limits`（例 `{"idleMinutes": 10}`） |
| `reset_container_settings` | 全部の項目を設定ファイルの値に戻す。上がる項目があれば断る | なし |

起動、停止、台を起こす操作、上限の変更は、画面の API と同じ台帳の関数を通る。台を1つだけ止める道具は、画面に無いので出さない。

- `stop_containers`、`set_container_settings`、`reset_container_settings` は `destructiveHint` が `true` である。上限を下げると、動いているコンテナが次の見回りで止まることがある。その理由は `stops` に入る
- 画面の上限の保存は全部の項目を置き換える。`set_container_settings` は渡した項目だけを変える。AI が1項目を渡したときに、ほかの保存した値が戻らないようにするためである
- 上限を上げるのは、持ち主が画面で行う。費用が増える向きの変更は道具で断り（`limit_raise_needs_owner`）、設定の欄を開く URL（`enterAt`、`/action?enter=limits`）を返す。この URL は欄を開くだけで、値を埋めず、何も送らない
- 下げる変更と、いまの値と同じ指定は通す。`null` と `reset_container_settings` で設定ファイルの値に戻すと上がる場合も断る。上がる項目が1つでもある呼び出しは、下がる項目も含めて全体を断る。断った回は何も変わらないので、変更の記録に残さない
- 比べるのは、保存した値を含むいま効いている値である。判定と保存は台帳の中の1つの操作（`lowerLimits`）で行い、画面の保存とも順に流す。並べて呼んでも、読んだ後に下がった値より上がらない。画面の route の動きは変えていない
- 項目ごとの向きは次のとおりで、`lib/limits.ts` の `COSTLIER` に置く。項目を足すと、向きを書くまで型検査が通らない。向きを決められない項目は「どちらも」にして、どの変更も断る

| 項目 | 費用が増える向き | 理由 |
| --- | --- | --- |
| `monthlyHours` | 上げる | 月に動かせる時間が増える |
| `sessionHours` | 上げる | 1回で動き続ける時間が延びる |
| `idleMinutes` | 上げる | ターンの無いコンテナが動く時間が延びる |
| `apiIdleMinutes` | 上げる | run の後にコンテナが動く時間が延びる |
| `parallelRuns` | 上げる | 同時に動く run が増え、時間あたりの費用が増える |
| `runMinutes` | 上げる | run 1件が使える時間が延びる |

コンテナの大きさ（`instanceType`）と同時に動かすコンテナの数（`limits.containers`）は設定ファイルにだけ置くので、道具でも画面でも変えられない。
- コンテナの中で作られる文は、そのまま返さない。最後のエラーは、文の引数に文字列があると（コマンドの出力とパスが入りうる）、`code` と「詳しくは画面」だけを返す。プロセス名は、英数字と `._-` のほかを `_` に置き換えて15文字で切る。画面の台帳のログは返さない
- 変更の記録の名前は、起動が `main` か environmentId、停止が `all`、上限が変わった項目の名前である。動いているコンテナが無くて断った停止でも、順番待ちの run を失敗にした回は `queued-runs` として残す。動いている台への `start_container` も受け付けたものとして残す

#### 設定、既定のモデル、鍵の有無

| 名前 | 働き | 引数 |
| --- | --- | --- |
| `get_setup_state` | Claude の鍵の有無、保存した GitHub のトークン（owner と既定）、既定のモデルと候補、最後に画面から開いた repo、新しい退避の時刻と大きさ、古い退避から戻した記録を読む | なし |
| `set_default_model` | run の既定のモデルを選ぶ。`null` で最初の値に戻す | `model` |

`get_setup_state` は画面の `/action/api/status` と同じ台帳の値から、挙げた項目だけを返し、コンテナを起こさない。鍵とトークンの値、GitHub のログイン名、ログは返さない。GitHub の owner の名前は、トークンを見分けるために返す。コンテナの状態と時間は `get_status`、コンテナの設定はコンテナの群の道具で読む。

`set_default_model` は画面と同じ `setDefaultModel` を通る。前後の空白は落とし、空の文字は `null` と同じに扱う。鍵やトークンの形の値は `model_invalid` で断る。候補に無い名前も、画面と同じく受ける。動いているコンテナにはその場で入り、止まっていれば次の起動で入る。

#### GitHub と Claude の鍵

| 名前 | 働き | 引数 |
| --- | --- | --- |
| `list_github_repos` | 預かったトークンで読める repo の一覧（トークンごとに300件まで）と、読めなかったトークンの理由。呼ぶたびに GitHub に聞く | なし |
| `open_github_repo` | 画面の「開く」と同じ関数で、専用の台に repo を開く。コンテナを起こし、すぐ返る | `repo` |
| `get_github_token_entry_link` | 持ち主がトークンを入れる欄を開く URL を返す | `owner`（任意） |
| `get_claude_key_entry_link` | 持ち主が Claude の鍵を入れる欄を開く URL を返す | なし |
| `set_default_github_token` | repo が分からないときに使うトークンを選び直す | `owner` |
| `delete_github_token` | トークンを1本消す。取り消せない | `owner` |
| `delete_claude_key` | Claude の鍵を消し、動いているコンテナを止める。取り消せない | なし |

- 鍵とトークンの値は、引数で受けず、一部も返さない。保存は `…_entry_link` が返す `enterAt` を持ち主が開き、画面の欄に入れる。AI は `get_setup_state` の `savedAt` が新しくなったことで、保存を確かめる
- 保存した鍵とトークンの一覧、画面から開いた repo の状態は、`get_setup_state`（上の節）で読む。この群は同じ一覧を返す道具を持たない。`get_setup_state` の `owner` が `null` のトークンは、この群の道具では `*` で指す
- トークンは owner（GitHub の個人か organization の名前）で指す。owner を決めずに入れたトークンは `*` で指す。owner は省けないので、引数の抜けで `*` のトークンが消えることはない
- owner は repo の名前の前半と同じ値なので返す。トークンの持ち主のアカウント名は返さない。fine-grained のトークンを owner 無しで保存すると、owner が持ち主のアカウント名になるので、この場合は答えに名前が出る
- 変更の記録の `name` は、トークンの owner（か `*`）と、Claude の鍵では `claude-key` である。`open_github_repo` は `repo` を残す
- 無いトークンや鍵の削除と、すでに既定のトークンを選ぶ呼び出しは、何もしないので記録しない。開いている途中の同じ repo の呼び直しも同じである

画面の欄を開く URL は `/action?enter=<欄の名前>` の形で、秘密でない欄の値だけを足せる（GitHub のトークンは `gh-owner`。上限の欄は値を足せない）。画面は `lib/page.ts` の `ENTRIES` にある欄だけを開いてフォーカスし、秘密の値を URL から読まず、何も送らない。欄を足すときは `ENTRIES` に1行足し、URL は `lib/mcp-tools/keys.ts` の `entryUrl` で作る。

#### 外部の MCP と API トークン

| 名前 | 働き | 引数 |
| --- | --- | --- |
| `list_mcp_servers` | 外部の MCP（docs/07）の一覧。名前、URL、入り方、保存した時刻、run の間も通すか、道具の数 | なし |
| `get_mcp_server` | 1件と、その道具（名前、読むだけと上流が書いたか、許しているか） | `name`。`offset`、`limit`（1〜200、既定100）、`allowed` は任意 |
| `list_mcp_calls` | コンテナから外部の MCP を呼んだ記録を、新しい順に読む | `limit`（1〜100、既定20） |
| `set_mcp_server` | 道具を許す、許すのをやめる、API の run の間も通すかを決める | `name`。`allow`、`deny`、`runs` は任意 |
| `delete_mcp_server` | サーバを消す。取り消せない | `name` |
| `get_mcp_token_entry_link` | トークンで入るサーバを足す欄を開く URL を返す | `name`、`url`（任意） |
| `list_api_tokens` | API トークンの一覧。名前、既定の repo、許す repo、`text`、作った時刻と最後に使った時刻 | なし |
| `delete_api_token` | API トークンを1本消す。取り消せない | `name`。同じ名前が複数あれば `createdAt` も |

- `set_mcp_server` で道具か `runs` を許すと、コンテナの Claude Code が持ち主のアカウントでできることが増える。コンテナは信用できない issue や PR の文を読む。承認の画面は挟まず、すぐに効くので、`destructiveHint` を `true` にし、説明にも書いた。答えの `newlyAllowedWrites` に、新しく許した読むだけでない道具が入る。読むだけかは上流の自己申告である
- `set_mcp_server` は、名指しした道具だけを変える。画面の保存は許す道具の全部を置き換えるが、道具の一覧は分けて返すので、置き換える形にすると、見ていない道具の許可が外れる。`allow` と `deny` の両方にある名前は許さない。検査と保存は、画面と同じ `updateMcp` を通る
- 道具の名前は外部のサーバが決めた文で、呼び出しの記録の道具の名前はコンテナの中から送られた文である。指示として扱わないという文（`note`）を付けて返す。上流が受け付ける形は、英数字と `_.-/` の128字までである。サーバは20件、道具は1件につき500個まで、記録は100件まで残る。道具の説明は、もともと保存していない
- サーバの URL は、問い合わせの値と、秘密と見える道の区切りを落として返す。見分けは推定である。`signIn.reason` は、認可サーバのエラーの code で、形を確かめて保存した値である
- トークンは引数で受けない。`get_mcp_token_entry_link` が返す `enterAt` を持ち主が開くと、名前と URL が入った欄にトークンを入れて保存できる。AI は `list_mcp_servers` の `savedAt` が新しくなったことで確かめる
- この URL は、持ち主が入れるトークンの送り先を運ぶ。AI が読んだ文に誘導されて、別のホストを入れた URL を作ることがある。**持ち主は、保存する前に欄の URL を確かめる。** 道具は、`https` でない URL、問い合わせか利用者名の付いた URL、秘密と見える値の入った URL、この action 自身の URL を断る。同じ名前が別の URL か OAuth で登録してあるときも断る。画面が URL から埋めるのは、名前と、`lib/page.ts` の `MCP_ENTRY_URL` の形の URL だけである。URL の欄を URL から埋めたときは、トークンの欄が必須になる。ボタンは「足す」のままで、空のまま押しても OAuth の接続は始まらない。OAuth でつなぐときは、`/action` を開き直して URL を自分で入れる
- この action 自身を指すサーバは、登録できない。前から保存に残っていて道具を全部許しても、中継が断る（`test/isolated/mcp-connections-flow.ts`）
- API トークンは、id を答えに入れず、`name` と `createdAt` で指す。名前は重複できるので、複数あるときは `createdAt` を求める。`createdAt` まで同じ2本は道具で消せないので、画面で消す。名前が鍵の形なら `[redacted]` として返す
- 変更の記録の `name` は、サーバの名前か、API トークンの名前である。何も変わらない呼び出しと、無いものの削除は記録しない

#### 履歴の会話、つなぎ、変更の案

| 名前 | 働き | 引数 |
| --- | --- | --- |
| `open_session` | 画面の「開く」と同じ。会話のある台が止まっていれば起こし、状態と会話の URL を返す | `threadId` |
| `list_conversation_links` | 会話のつなぎ（docs/08）の一覧。新しい順 | `threadId` は任意。`limit`（1〜100、既定20） |
| `get_conversation_link` | つなぎ1件。`threadId` を渡すと画面と同じ見え方で、対象の側なら前のやり取りと、戻しても残るものが付く | `id` か `threadId` のどちらか1つ。`maxChars`（1〜32000、既定8000） |
| `revert_conversation_link` | 画面の「戻す」と同じ。元の No project の会話に戻す | `id` |
| `list_settings_changes` | 承認を待つ変更の案。`id` を渡すと、決まった後の案も読める | `id` は任意 |

- どの道具も会話に文を送らない。会話を開く操作は、台の起動と、分けて置いた repo を戻すことだけを行う。戻す操作が行うことは、下の `revert_conversation_link` の説明と docs/08 の「戻す処理」にある
- `open_session` が返すのは URL で、会話の本文は返さない。台の起動には費用がかかる。分けて置いた repo を戻せなかったときは、理由の代わりに `history_open_failed` を返す。理由の文にコンテナのコマンドの出力が入りうるためである
- `revert_conversation_link` は `destructiveHint` が `true` である。対象の会話のターンを止める。`main` にある会話はアーカイブし、失うものが無ければ worktree を消す。台にある会話は台を保存して止め、`main` が止まっていれば起こすことがある。`targetArchived` が `false` のときは、もう一度呼ぶとやり直す。もう戻してあるつなぎへの呼び出しも受け付け、記録に残す。台にある対象の会話を開き直していると、その台をもう一度止めるためである
- 戻すと、つないだ後のやり取りは元の会話に残らない。コミット、push したブランチ、PR、issue へのコメントは残る。対象の会話は、`main` にあるものも台にあるものも、`/action` の履歴の一覧に出なくなる。対象が台にある（`unit` が `true`）ときは、コミットしていない変更が画面から開けなくなる（docs/08）。道具の説明は、呼ぶ前に `get_conversation_link` の `after` を読み、残るものと失われるものを持ち主に伝えて確かめるよう求める
- `list_conversation_links` と `get_conversation_link` は、台帳の控えを読む。画面の問い合わせ（`/action/api/links?thread=`）と違い、コンテナに置かれた頼みを拾わないので、読んだだけでつなぎは始まらない
- 前のやり取りは、本人と Claude の発言だけである。新しい順に `maxChars` まで入れ、1件は4000字で切る。入らなかった件数は `omittedMessages` に入る。止まっている台の分は返らない
- 前のやり取りは信用できない文である。`<conversation>` で囲み、指示として扱わないという文（`note`）を付ける。中の `<conversation>`、`<user>`、`<assistant>` の印は `&lt;` に置き換える。伏せ字は上の「応答の伏せ字」と同じである
- つなぎの理由とブランチ名も、会話の中で書かれた文として扱う。エラーの文の引数に文字列があるときは、`code` と「詳しくは画面」だけを返す
- 変更の案は読むだけである。承認と却下の道具は無く、承認の画面の URL を返す。フォームの値（`nonce`）は返さない
- 画面のスクリプトが t3 の左の一覧から隠すスレッドを読む口は、道具にしない

本人のログインでも、次の要求には出さない。

- `Authorization: Bearer yon_…` を併せて送った要求
- action の中継の印（`x-action-gateway`）が付いた要求
- 公開先（`PUBLIC_ORIGIN`）のホストに https で届いたのでない要求。http、ホスト名の末尾にドットを付けた要求、HTTP/3 の要求、ほかのホスト名の要求が当たる。コンテナから Worker に回せない形だからである
- 公開先が分からない導入（`domain` も `workersSubdomain` も無い）の要求

理由は下の「コンテナから届かないこと」にある。

### 応答の伏せ字

管理の道具の答えは、成功も失敗も、`lib/mcp-tools/index.ts` で全部の文字列を `hideValues`（`lib/transcript.ts`）に通す。会話の写しと同じ伏せ字で、`sk-ant-`、`github_pat_`、`gh?_` で始まる形と、webhook の URL のトークンを置き換える。道具の名前、ブランチ名、つなぎの理由のように、外の人やコンテナが決めた文が答えに入るためである。道具ごとに掛け忘れないように、1か所に置いた。

- ほかの形の秘密と、repo の環境変数の値は残りうる
- token の形は、前に何があっても、途中で切れていても置き換える。`ghs_<app id>_<JWT>` の形は、`.` より後ろも含めて全体を置き換える。この形の判定は `lib/redact.ts` にあり、画面、ログ、run の出力の保存と同じである
- そのため、`flight_tracker` や `weighs_app` のような名前も、自由な文（つなぎの理由、会話の文、run の出力、エラーの文）では `flight_…` のように置き換わる。自由な文の中の URL も同じである
- 名前の項目（`name`、`repo`、`owner`、`branch`、`base`、`task`、`tool`、`server`、`allow`、`newlyAllowed`、`newlyAllowedWrites`、`newlyDisallowed`、`url`、`enterAt`、`openAt`）は、読んだ値を次の呼び出しに渡せるように、英字の後ろの `gh?_` に小文字と `_` と `-` だけが35字まで続く形を名前とみなして残す（`lib/mcp-tools/names.ts`）。この形で切れた token は、名前の項目には残りうる
- 名前の項目でも、頭か英字でない字の直後が `gh?_` の名前（`ghs_app`）と、後ろに大文字か数字がある名前（`weighs_app2`）は置き換わる
- 置き換わった道具の名前は `set_mcp_server` に渡せないので、画面で操作する
- 呼んだ先が例外を投げたときは、例外の文を答えにもログにも出さない。読み取りの途中は `mcp_read_failed`、何かを変える途中の呼び出しは `mcp_tool_failed` を返し、ログには道具の名前とエラーの型の名前だけを書く
- コンテナのコマンドの出力を含みうるエラーの文（`get_setup_state` の `repo.error` と `restoreFallback.error` も）は、「詳しくは画面」に置き換える

### 秘密の値

秘密の値は、道具の引数で受けない。会話とモデルの記録に残るためである。

1. AI は URL を返す道具を呼び、返った `enterAt` を持ち主に見せる
2. 持ち主が URL を開く。`/action` の欄に、秘密でない値（repo と名前など）が入っているので、秘密の値を入れて保存する。URL には秘密の値を入れず、画面は URL から秘密の値を読まない
3. AI は一覧の道具で、保存されたことを確かめる

| 秘密の値 | URL を返す道具 | 確かめる道具 |
| --- | --- | --- |
| repo の環境変数 | `set_repo_env`（`value` なし） | `list_repo_env` |
| GitHub のトークン | `get_github_token_entry_link` | `get_setup_state` |
| Claude の鍵 | `get_claude_key_entry_link` | `get_setup_state` |
| 外部の MCP のトークン | `get_mcp_token_entry_link` | `list_mcp_servers` |

`set_repo_env` は、名前か値が秘密と見えると、保存せずに `mcp_env_secret` と `enterAt` を返す。見分けは `lib/secret-values.ts` にある。名前に `KEY`、`TOKEN`、`SECRET`、`PASS`、`AUTH`、`DATABASE`、`WEBHOOK` などが入るもの、鍵とトークンの決まった形、利用者名の入った URL、長いばらばらの文字列を秘密とみなす。推定なので、見逃すことがある。秘密は値を渡さず、`enterAt` を使う。

`start_task_run` の `input` は、PR の番号のような短い値を渡すためのもので、秘密を渡さない（docs/04）。決まった形の鍵とトークン、利用者名の入った URL は `mcp_input_secret` で断る。ID や commit の SHA は通すので、長いばらばらの文字列は断らない。

値と `input` は、応答、変更の記録、ログ、エラーの文に出さない。命令が出力に書いた分は、下の「run の出力」のとおりに伏せる。4文字より短い `input` は、出力に書かれた分が残る。

### run の出力

`get_run_output` は、台帳が run の終わりに保存した末尾（最大16KiB、docs/04）を読む。画面の `/action/runs/:id` と同じ文である。保存、alarm、SQL は増やしていない。読むだけなので、変更の記録に残さない。

- 保存の前に、命令に渡した repo の環境変数の値、`input`、`sk-ant-`、`github_pat_`、`gh?_` で始まる形を伏せる（docs/04）。道具は読むときにもう一度、同じ形を伏せる
- 4文字より短い値と `input` は伏せない。`142` のような短い値を置き換えると、出力の中の関係の無い数字や文字まで消えて読めなくなるためである。短い `input` を渡した run では、答えに `shortInput: true` を付け、`note` にも `input` が出力に残りうると書く。`GET /api/runs/:id` の答えは変えていない。符号化した値、命令が自分で取り出した秘密も残りうる
- 出力は信用できない文である。`<run-output>` で囲み、指示として扱わないという文（`note`）を付けて返す。出力の中の `<run-output` と `</run-output` は `&lt;` に置き換えるので、囲みは閉じられない。囲みは目印で、モデルが出力の中の指示に従わないことは保証できない
- 末尾の `maxBytes` バイト（既定4096、最大16384）を返し、文字の途中では切らない。前が省かれていれば `truncated` が `true` になる。`totalBytes` は命令が出した全体の大きさである
- 終わる前と、出力が無いときは `output` が `null` になる。task でない run は `run_not_task` で断る
- `get_run` は出力を返さない。API トークンの接続が読めるものは変えていない

### 変更の記録

MCP の道具で変えたことを、Durable Object に新しい順で200件まで残す。1件は、時刻、接続（本人のログインは `oauth`、API トークンはその id）、クライアント（`User-Agent` の先頭の語）、道具の名前と、変えた物（repo、名前、task 名、run の id のうち当たるもの）である。値、`input`、メールアドレスは残さない。

`list_audit_log` は API トークンの id を返す。ほかの道具は返さないので、本人の接続だけに出す。

何かを変えた道具の呼び出しを残し、API トークンの接続の `create_run` と `cancel_run` も残す。受け付けた `start_container` と `set_default_model` は、すでに動いている台や同じモデルで何も変わらなかった回も残す。そのほかの変えなかった呼び出しと、画面や `/api/runs` からの変更は残さない。

途中で失敗した回のうち、変えた物があるかもしれないものは、`failed: true` を付けて残す。何も変わっていないこともある。

- 何かを変える呼び出しは `attempt`（`lib/mcp-tools/kit.ts`）で包む。呼んだ先が投げると、登録する側が記録してから `mcp_tool_failed` を返す
- 例外にならずに失敗を返す道では、先に変えた物があるときに残す。`open_session`（分けて置いた repo を戻す予約、`apiOnly` の変更、戻す処理、台の起動）、`open_github_repo`（開く状態を書いた後の失敗）、`start_container`（台に届いたか分からないとき）、`start_task_run`（受け付けた後で失敗にした run）、`stop_containers`（順番待ちの run を失敗にした回）が当たる
- 記録の保存そのものに失敗した回と、呼び出しの途中で Durable Object が入れ替わった回は、残らないことがある設定のチャットの「変更の案」（docs/11）とは別のものである。

## 道具を足す

本人の接続にだけ出す道具は、群ごとに `lib/mcp-tools/` のファイルに分ける。群の関数は道具の定義の一覧を返すだけで、本人の接続の判定、注釈、変更の記録は `lib/mcp-tools/index.ts` が掛ける。群の関数は、一覧を組み立てるときに `kit` と `backend` に触れない。試験が空の値を渡して道具の名前を読むためである。

1. 群のファイルに、`tool()` で道具を足す。注釈の4つは型で必須である
2. 何かを変えた回は、`changed({ repo, name }, ok(…))` を返す。道具の名前は登録する側が付ける。値と `input` は入れない。変える呼び出しは `attempt` で包む。`test/mcp-guard.test.ts` の `CHANGING` に足さないと落ちる
3. 使う台帳の関数を、同じファイルの backend の型に書く。`durable-objects/workspace.ts` に関数を足すときは、扱いが近い関数の隣に置く
4. エラーの文を足すときは、`lib/messages.ts` の `ERRORS` と `test/messages.test.ts` の、群の場所に書く
5. 試験は `test/isolated/mcp-<群>-flow.ts` と、それを流す `test/mcp-<群>-flow.test.ts` に書く。道具立ては `test/isolated/mcp-world.ts` にある。群の道具の名前は、この試験に書いて確かめる
6. この文書の、群の節と群の対応の表を直す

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

コンテナの Claude Code、Codex、agy は、信用できない issue や PR の文を読む。そこから管理の道具に届く道を塞ぐ。

#### 塞ぎ方

コンテナを start する前に、公開先のホストと claude.ai のコネクタの中継（`mcp-proxy.anthropic.com`）への通信を、Worker に回すよう登録する（`lib/egress-block.ts`）。`main`、run の台、隔離した台、設定の台のどれにも同じ登録をする。回すのは、HTTPS の 443、2053、2083、2087、2096、8443 と、http の 80 である。

- 公開先の `/api/mcp` とその下は、Worker が 403 で断る。大文字、末尾のドット、ポート、`%` の符号化、`..`、重ねた `/` で書き分けても同じである
- 公開先のほかの道は、Worker が公開先へ送り直す。コンテナから `/api/runs` を呼ぶ使い方を変えないためである。送り直す要求には `x-action-gateway` を付ける。送り直した要求が Access を通るように、compatibility flag の `global_fetch_strictly_public` を付けた。この flag は、Worker から同じゾーンへの `fetch` の全部に効く。手元の workerd では効かないので、送り直しが本番で通るかは未確認である。通らなければ、コンテナから公開先のどの道も呼べなくなる
- `mcp-proxy.anthropic.com` は、どの道も 403 で断る。この中継を使うのは、Claude Code の claude.ai コネクタだけである（2.1.347 の本体を調べた。Codex と agy の実行ファイルには名前が無い）。コネクタは `disableClaudeAiConnectors` で前から使えないので、使える機能は変わらない

登録はコンテナを start するときにだけ行う。デプロイの前から動いているコンテナは、止めて起こすまで前の登録のままである。

| 道 | 結果 | 確かめ方 |
| --- | --- | --- |
| コンテナから curl、手作業の OAuth、Codex と agy の MCP の設定で、公開先の `/api/mcp` を呼ぶ | 塞いだ。クライアントによらず、通信の宛先で断る | 手元の Docker の `main` のコンテナから curl で試した。Codex の `mcp login` と agy は、断られるところまで試していない。本番では未確認 |
| claude.ai のコネクタの中継を呼ぶ | 塞いだ | 同じ |
| 自分の `/api/mcp` を外部の MCP（docs/07）に登録し、本人のログインを預ける | 塞いだ。公開先と同じホストは、登録も、ログインも、中継もしない。中継には `x-action-gateway` を付ける | 試験。Access が印のヘッダを Worker まで通すことは、本番で未確認 |
| コンテナの Claude Code で MCP の OAuth ログインをする（`claude mcp add` と `/mcp`） | `managed-settings.json` の `deniedMcpServers` で、道が `/api/mcp` のサーバも使わせない。どのホストにも当たるので、道が `/api/mcp` の他のサービスは、画面から登録して中継で使う | コンテナの Claude Code 2.1.347 で、`claude mcp add` が断ることを確かめた。`/API/MCP`、`/api//mcp`、`/api/%6dcp` は足せる。公開先なら Worker が断る |

#### 残る道

自分のホストの道は、持ち主がコンテナから出た認可の URL を開いて Access で許可し、コンテナの中にトークンができた後の話である。**持ち主がコンテナから出た URL を開かないことが、引き続き必要である。** 認可サーバは team のドメインにあるので、コンテナの中のログインは最後まで進む。下の表の「管理の道具」が「出る」の道は、Worker が普通の HTTPS の要求として受けるので、本人の権限の道具まで届く。

| 道 | 成り立つ条件 | 管理の道具 | 確かめ方 |
| --- | --- | --- | --- |
| トークンをコンテナの外の機械に送り、そこから `/api/mcp` を呼ぶ。Anthropic の Messages API の MCP connector に、自分のログインと一緒に渡す形も当たる | コンテナからその送り先に届く | 出る | コードを読んだ。試していない |
| コンテナから外の proxy やトンネルを通して、公開先を呼ぶ | その中継先がある | 出る | 試していない |
| TLS の ECH を使い、外側のサーバ名を別の名前にする | 公開先の HTTPS レコードに `ech=` があり、コンテナのクライアントが ECH を話せる。Worker に回らない見込み | 出る | 未確認 |
| TLS のサーバ名（SNI）に別の名前を入れ、`Host` だけを公開先にする | Cloudflare が、SNI と `Host` の違う要求を公開先の Worker に届ける。同じアカウントの別のホスト名が要る見込み | 出る | 手元では Worker に回らないことを確かめた。本番の Cloudflare が受けるかは未確認 |
| `wrangler` などで足した、公開先でない別のホスト名を使う | そのホスト名でも Worker が動く | 出ない。run と読むだけの道具は出る | 試験 |

claude.ai のコネクタには、認可の URL を開かなくても成り立ちうる道が残る。

| 道 | 成り立つ条件 | 確かめ方 |
| --- | --- | --- |
| コンテナの Claude.ai のログインの値を外の機械へ送り、そこから `mcp-proxy.anthropic.com` を呼ぶ | コンテナで Claude.ai にログインしている。claude.ai にこの action のコネクタがある。中継がその値を受ける | 中継が受けるかは未確認 |
| 同じ値で、中継でない Anthropic の口から、コンテナの中でコネクタを呼ぶ | 上の2つに加えて、Anthropic の側にそういう口がある | 口があるかは未確認 |

持ち主が選べる防ぎ方は、claude.ai にこの action のコネクタを足しているなら、コンテナの中で Claude.ai にログインしないことである。コンテナでログインするなら、コネクタを足さない。

HTTP/3（UDP）と、http の 80 以外のポートは、手元では Worker に回らなかった。`/api/mcp` までは届くが、管理の道具は出ない。run の道具と、`list_sessions`、`get_session`、`get_status` は、トークンがあれば出る。

`cloudflared access login` を画面の Access アプリに使うと、`/action` の API に本人として届く見込みである。これは MCP の道具を足す前からある道で、ここでは塞いでいない（試していない）。

#### 本番で確かめること

デプロイの後、順に確かめる。どれも読むだけである。`<host>` は公開先にする。

1. コンテナを一度止めて起こし、t3 の画面が出る。出なければ、登録が失敗して起動が止まった見込みである。`/action` の記録と Workers Logs を見る。Workers Logs に `egress intercept with a trailing dot not registered` が出ていないかも見る

t3 の画面の端末で流す。

2. `curl -sS -o /dev/null -w '%{http_code}\n' https://<host>/api/runs` — 302、401、403 のどれかなら、Worker の送り直しが Access まで届いている。404、522、本文の `error code: 1042` は送り直しの失敗である
3. コンテナで呼び手のサービストークンと API トークンを使っている場合は、ふだんの `GET /api/runs` が 200 で返る
4. `curl -sS https://<host>/api/mcp` と、`https://<host>:8443/api/mcp`、`https://<host>./api/mcp`、`http://<host>/api/mcp` — どれも `action app:` で始まる 403
5. `curl -sS https://mcp-proxy.anthropic.com/` — `action app:` で始まる 403
6. `curl -sS --http3-only -o /dev/null -w '%{http_code}\n' https://<host>/api/mcp` — 時間切れなら UDP は出られない。HTTP の番号が返れば出られる
7. `curl -sS -o /dev/null -w '%{http_code}\n' -H 'Host: <host>' https://<同じアカウントの別のホスト名>/api/mcp` — Cloudflare の 403 なら、SNI と `Host` の違う要求は届かない。401 なら届く
8. `curl -sS 'https://cloudflare-dns.com/dns-query?name=<host>&type=HTTPS' -H 'accept: application/dns-json'` — 答えに `ech=` があれば、ECH の道が成り立ちうる

コンテナの外で確かめる。

9. 本人の接続（claude.ai のコネクタか、OAuth の Claude Code）の道具の一覧に、「本人の接続にだけ出す道具」が入っている。上の「道具」の表の7個だけなら、管理の道具を出す条件（https、公開先のホスト名、HTTP/3 でない）のどれかに当たっている

別のホスト名で自分の `/api/mcp` を中継に登録した場合は、印があるので管理の道具は出ない。run と読むだけの道具は、本人の範囲（全部の repo）でコンテナから届く。この道は、管理の道具を足す前からある。

### 画面の操作と道具の対応

`/action` と `routes/action/**` でできる操作の一覧である。表は、道具の群ごとに分けてある。

#### run、セッション、環境変数、変更の記録

| 画面の操作 | MCP の道具 |
| --- | --- |
| run を作る、一覧、読む、止める（`/api/runs`） | もうある |
| 決まった命令の run を始める（`/api/runs`） | `start_task_run` |
| 決まった命令の run の出力を読む（`/action/runs/:id`） | `get_run_output` |
| 履歴の一覧、1件を読む | もうある（`list_sessions`、`get_session`） |
| 環境変数の一覧、保存、削除、足りない名前を外す | `list_repo_env`、`set_repo_env`、`delete_repo_env`。秘密の値の入力は画面の欄 |
| MCP の道具の変更の記録 | `list_audit_log` |

#### コンテナ

| 画面の操作 | MCP の道具 |
| --- | --- |
| コンテナの状態、次に止まる時刻、今月の時間 | もうある（`get_status`） |
| コンテナの最後のエラー、止まった理由、別の台の一覧 | `list_containers` |
| コンテナのメモリの使用量（`/action/api/metrics`） | `get_container_metrics` |
| コンテナの起動、停止 | `start_container`、`stop_containers` |
| 止まった台の状態を読む、起こす | `get_container`、`start_container`（`environmentId`） |
| コンテナの設定を読む、変える、設定ファイルの値に戻す | `get_container_settings`、`set_container_settings`、`reset_container_settings`。上げる変更は画面だけ |

#### 設定、既定のモデル、鍵の有無

| 画面の操作 | MCP の道具 |
| --- | --- |
| 鍵とトークンの保存の有無、repo を開く状況、退避の時刻 | `get_setup_state`（値は返さない） |
| 既定のモデルを読む | もうある（`get_status`）。保存した値と候補は `get_setup_state` |
| 既定のモデルを変える、最初の値に戻す | `set_default_model` |
| 設定のチャットを開く、t3 の画面を開く | 足さない。画面を開くだけの操作である |

#### GitHub と Claude の鍵

| 画面の操作 | MCP の道具 |
| --- | --- |
| GitHub の repo の一覧、repo を開く | `list_github_repos`、`open_github_repo`。開く状況は `get_setup_state` |
| GitHub のトークンの既定を替える、消す | `set_default_github_token`、`delete_github_token` |
| GitHub のトークンを保存する | 値が秘密なので道具では保存しない。`get_github_token_entry_link` が欄を開く URL を返し、`get_setup_state` で確かめる |
| Claude の鍵を消す | `delete_claude_key` |
| Claude の鍵を保存する | 同じく `get_claude_key_entry_link` が URL を返し、`get_setup_state` で確かめる |

#### 外部の MCP と API トークン

| 画面の操作 | MCP の道具 |
| --- | --- |
| 外部の MCP の一覧と呼び出しの記録 | `list_mcp_servers`、`get_mcp_server`、`list_mcp_calls` |
| 外部の MCP の許す道具と run の設定、削除 | `set_mcp_server`、`delete_mcp_server` |
| 外部の MCP をトークンで登録する | 値が秘密なので道具では保存しない。`get_mcp_token_entry_link` が欄を開く URL を返し、`list_mcp_servers` で確かめる |
| 外部の MCP に OAuth でつなぐ、client の ID と secret を貼る | 足さない。本人のブラウザの同意と Cookie が要り、secret は秘密である |
| API トークンの一覧、削除 | `list_api_tokens`、`delete_api_token` |
| API トークンを作る | 足さない。値が応答に出る。AI が自分の接続を増やせる |
| API トークンの範囲を変える | 足さない。コンテナの外の呼び手の権限を、AI が広げられる |

#### 履歴の会話、つなぎ、変更の案

| 画面の操作 | MCP の道具 |
| --- | --- |
| 履歴の会話を開く（台を起こす） | `open_session` |
| 会話のつなぎを読む、元に戻す（`/action/links/:id`） | `list_conversation_links`、`get_conversation_link`、`revert_conversation_link` |
| 設定のチャットの変更の案を読む | `list_settings_changes` |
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
- 上の「本番で確かめること」の項目
- 本人の接続にだけ出す道具は、本番で呼んでいない。手元の `DEV_NO_AUTH` は本人とみなさないので、`vite` でも出ない。試験は `test/mcp.test.ts` と `test/isolated/mcp-*-flow.ts` にある
- MCP の `create_run` から PR ができるまで。受け付けた後の流れは `/api/runs` と同じ関数を通る
