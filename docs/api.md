# REST API

`GET /api/health`、`POST /api/auth/login`、`POST /api/auth/passkey/exchange` は認証不要。それ以外のAPIは `Authorization: Bearer <token>` が必要です。

| Method         | Path                       | 内容                                                                                               |
| -------------- | -------------------------- | -------------------------------------------------------------------------------------------------- |
| GET            | /api/health                | ヘルスチェック。`features`（対応機能）、`version`、`commit`                                        |
| POST           | /api/auth/login            | `{username,password}` → `{token,username}`                                                         |
| POST           | /api/auth/logout           | 現在のセッション失効                                                                               |
| POST           | /api/auth/passkey/exchange | `{code,verifier}` → `{token,username,expiresAt}`。パスキーのページが返したコードをセッションに交換 |
| GET            | /api/auth/passkeys         | 登録済みパスキー `[{id,name,rpId,createdAt,lastUsedAt}]`                                           |
| POST           | /api/auth/passkeys/ticket  | パスキー登録用の使い捨てチケット（5分）→ `{ticket}`                                                |
| DELETE         | /api/auth/passkeys/:id     | パスキーを削除                                                                                     |
| GET / POST     | /api/lists                 | リスト取得 / 作成（name）                                                                          |
| PATCH / DELETE | /api/lists/:id             | 名前変更 / 削除                                                                                    |
| GET / POST     | /api/tasks                 | 全項目取得 / 作成                                                                                  |
| POST           | /api/tasks/reorder         | `{id,targetId,position: "before" または "after"}`                                                  |
| PATCH / DELETE | /api/tasks/:id             | 更新 / 削除                                                                                        |
| POST           | /api/import                | `{items}`（1〜10000件）を一括追加。CSVインポート用                                                 |
| POST           | /api/images                | 画像本体（PNG/JPEG/GIF/WebP、10MBまで）を送信 → `{id,url}`                                         |
| GET            | /api/images/:id            | アップロードした画像                                                                               |
| GET            | /api/ogp?url=              | リンクカード用のOGP → `{url,title,description,image,siteName}`                                     |

- 作成は `listId` と `kind`（省略時task）。taskとdocは `title`、memoは `note`、tableは `cells`（1〜20列）が必要です。
- docはMarkdown本文を持つタスクです。`note` が本文（最大200000文字、前後の空白や改行もそのまま保存）で、タスクと同じく完了・ステップ・期限を持てます。
- docを取得するには `GET /api/tasks?include=doc`（並べ替えも `POST /api/tasks/reorder?include=doc`）を指定します。指定しないとdocは返りません。docを知らない旧バージョンのアプリが、ドキュメントを含むサーバーに接続しても壊れないようにするためです。
- 更新は `title`, `listId`, `completed`, `important`, `myDay`, `dueDate`, `note`, `steps`, `cells`。日付は `YYYY-MM-DD` または空文字。メモ・表の完了操作は不可。
- `kind: "doc"` を送るとタスクをその場でドキュメント化します（メモが本文になります）。task→docの変換だけが可能で、元には戻せません。
- ドキュメントの画像は `![代替テキスト](/api/images/<id>)` として本文に入ります。画像の取得にもトークンが必要です。
  表示サイズと切り抜きは代替テキストの `|` 区切りで指定します: `|400`（幅）、`|h300`（高さ）、`|400x300`（両方）、`|16:9`（比率で切り抜き）、`|top` `|bottom` `|left` `|right`（残す位置）。例: `![猫|400|16:9|top](/api/images/<id>)`
- `/api/ogp` はサーバーがページを取得してOGPを読みます。プライベートアドレス（127.0.0.1、10.0.0.0/8 など）には接続しません。取得できないときも `siteName` だけを返します。同時に取得するのは4件までで、デモ環境では訪問者ごとに1分30回までです。
- パスキーの作成・利用はAPIではなく、バックエンドが配信する `GET /passkey?mode=login|register&redirect_uri=&state=&code_challenge=|ticket=` のページで行います（`POST /passkey/options`、`POST /passkey/verify` はこのページ専用）。流れは[セルフホスト](self-hosting.md#パスキー)を参照してください。
- エラーは `{error: "メッセージ"}`。
