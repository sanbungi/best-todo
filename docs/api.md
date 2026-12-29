# REST API

`GET /api/health`、`GET /api/demo`、`POST /api/auth/login`、`POST /api/auth/passkey/exchange` は認証不要。それ以外のAPIは `Authorization: Bearer <token>` が必要です。

| Method         | Path                       | 内容                                                                                                                |
| -------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| GET            | /api/health                | ヘルスチェック。`features`（対応機能）、`version`、`commit`                                                         |
| POST           | /api/auth/login            | `{username,password}` → `{token,username,expiresAt}`                                                                |
| POST           | /api/auth/logout           | 現在のセッション失効                                                                                                |
| GET / PATCH    | /api/auth/session          | ログイン維持時間・有効なセッション数・このセッションの期限の取得 / `{sessionTtlHours}`（1〜8760）の変更             |
| POST           | /api/auth/sessions/revoke  | このセッション以外をログアウト                                                                                      |
| GET            | /api/demo                  | デモ環境の認証情報と次回リセット時刻（デモ環境以外では404）                                                         |
| GET            | /api/revision              | `{revision}`。データが書き換わるたびに変わる値。他の端末の変更の検知用                                              |
| POST           | /api/auth/passkey/exchange | `{code,verifier}` → `{token,username,expiresAt}`。パスキーのページが返したコードをセッションに交換                  |
| GET            | /api/auth/passkeys         | 登録済みパスキー `[{id,name,rpId,createdAt,lastUsedAt}]`                                                            |
| POST           | /api/auth/passkeys/ticket  | パスキー登録用の使い捨てチケット（5分）→ `{ticket}`                                                                 |
| DELETE         | /api/auth/passkeys/:id     | パスキーを削除                                                                                                      |
| GET / POST     | /api/lists                 | リスト取得 / 作成（`name`、または日付リストなら `listDate`。任意で `meal`）                                         |
| PATCH / DELETE | /api/lists/:id             | `name`, `icon`, `color`, `pinned`, `meal`（食事リスト）の変更 / 削除                                                |
| GET / POST     | /api/tasks                 | 全項目取得 / 作成                                                                                                   |
| POST           | /api/tasks/reorder         | `{id,targetId,position: "before" または "after"}`                                                                   |
| PATCH / DELETE | /api/tasks/:id             | 更新 / 削除                                                                                                         |
| POST           | /api/import                | `{items}`（1〜10000件）を一括追加。CSVインポート用                                                                  |
| POST           | /api/images                | 画像本体（PNG/JPEG/GIF/WebP、10MBまで）を送信 → `{id,url}`                                                          |
| GET            | /api/images/:id            | アップロードした画像                                                                                                |
| POST           | /api/meals/estimate        | 食事写真（JPEG/PNG/WebP、1.5MBまで）を送信 → `{foods,assumptions,model,cost}`。[食事記録](meal-estimation.md)を参照 |
| GET / PUT      | /api/vault                 | プライベートリストの鍵束の取得 / 設定・変更                                                                         |
| GET            | /api/vault/items           | プライベートリストの暗号文の一覧                                                                                    |
| PUT / DELETE   | /api/vault/items/:id       | 暗号文 `{data}` の保存 / 削除                                                                                       |
| GET            | /api/ogp?url=              | リンクカード用のOGP → `{url,title,description,image,siteName}`                                                      |

- 作成は `listId` と `kind`（省略時task）。taskとdocは `title`、memoは `note`、tableは `cells`（1〜20列）が必要です。
- docはMarkdown本文を持つタスクです。`note` が本文（最大200000文字、前後の空白や改行もそのまま保存）で、タスクと同じく完了・ステップ・期限を持てます。
- docを取得するには `GET /api/tasks?include=doc`（並べ替えも `POST /api/tasks/reorder?include=doc`）を指定します。指定しないとdocは返りません。docを知らない旧バージョンのアプリが、ドキュメントを含むサーバーに接続しても壊れないようにするためです。
- 更新は `title`, `listId`, `completed`, `important`, `myDay`, `dueDate`, `note`, `steps`, `cells`。日付は `YYYY-MM-DD` または空文字。メモ・表の完了操作は不可。
- `kind: "doc"` を送るとタスクをその場でドキュメント化します（メモが本文になります）。task→docの変換だけが可能で、元には戻せません。
- ドキュメントの画像は `![代替テキスト](/api/images/<id>)` として本文に入ります。画像の取得にもトークンが必要です。
  表示サイズと切り抜きは代替テキストの `|` 区切りで指定します: `|400`（幅）、`|h300`（高さ）、`|400x300`（両方）、`|16:9`（比率で切り抜き）、`|top` `|bottom` `|left` `|right`（残す位置）。例: `![猫|400|16:9|top](/api/images/<id>)`
- `/api/ogp` はサーバーがページを取得してOGPを読みます。プライベートアドレス（127.0.0.1、10.0.0.0/8 など）には接続しません。取得できないときも `siteName` だけを返します。同時に取得するのは4件までで、デモ環境では訪問者ごとに1分30回までです。
- パスキーの作成・利用はAPIではなく、バックエンドが配信する `GET /passkey?mode=login|register&redirect_uri=&state=&code_challenge=|ticket=` のページで行います（`POST /passkey/options`、`POST /passkey/verify` はこのページ専用）。流れは[セルフホスト](self-hosting.md#パスキー)を参照してください。
- `/api/vault*` が受け取るのは暗号文と鍵束だけです。暗号化と復号はクライアントで行い、サーバーは中身もパスワードも受け取りません。
- エラーは `{error: "メッセージ"}`。言語は `Accept-Language` に従います（日本語・英語）。

## MCP (任意)

`MCP_ENABLED=true` で有効になります。公開環境はHTTPS必須で、デモモードでは無効です。OAuth resource URIは `MCP_PUBLIC_URL` に `/mcp` endpointのcanonical URLを指定します。forwarded headersからURLを推測しません。

クライアントは `MCP_CLIENTS_JSON` に事前登録します。redirect URIは完全一致で照合され、HTTPSまたはloopback HTTPのみです。ChatGPTを登録するときは、ChatGPTの認証設定画面に表示されるredirect URIをコピーしてください（例: `https://chatgpt.com/connector_platform_oauth_redirect`）。client secretを必要とするクライアントは `client_secret_post` または `client_secret_basic` を使えます。`none` はpublic client用です。secretをソース管理しないでください。

ChatGPTではコネクタ作成時にMCP URL（`https://todo.example.com/mcp`）とOAuth認証を選び、管理画面に表示されたredirect URIをコピーして登録します。接続後に権限選択画面で閲覧・作成・編集の範囲を確認できます。ユーザーはいつでも `https://todo.example.com/mcp/connections` を開いて接続済みアプリを確認し、個別に取り消せます。接続管理はBest ToDoの既存passwordまたはpasskeyでログインします。

設定例（secretは生成した十分に長いランダム値に置き換えます）:

```dotenv
MCP_ENABLED=true
MCP_PUBLIC_URL=https://todo.example.com/mcp
MCP_CLIENTS_JSON='[{"client_id":"chatgpt","client_name":"ChatGPT","redirect_uris":["https://chatgpt.com/connector_platform_oauth_redirect"],"token_endpoint_auth_method":"client_secret_post","client_secret":"replace-with-a-random-secret-of-at-least-32-characters"}]'
```

MCP OAuth endpoints: `/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server`, `/mcp/authorize`, `/mcp/token`, `/mcp/revoke`。Authorization Code + PKCE S256、state、resource bindingを必須にし、同意画面では既存passwordまたはpasskeyログインを使います。access tokenは15分、refresh tokenは30日です。refresh tokenを交換すると旧tokenは使い捨てになり、再使用が検出されると同じgrantの全tokenを失効します。

OAuth scopes:

- `read`: `list_lists`, `get_list`, `list_entries`, `get_entry`
- `create`: `create_list`, `create_entry`
- `update`: `update_list`, `update_entry`, `set_entry_completed`, `reorder_entry`

`list_entries`は検索、list/kind/completion filter、pagination、短いsummaryを返します。全文は`get_entry`で取得します。MCPから削除、任意REST呼び出し、暗号化Vault、画像操作、import、食事推定は提供しません。
