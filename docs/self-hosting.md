# セルフホスト

Best ToDoは、バックエンド（認証付きREST API / SQLite）とフロントエンド（静的ファイル配信）を**別々に**起動・デプロイします。接続先URLはビルド時に埋め込まず、利用者がログイン画面で指定します。

```mermaid
flowchart LR
  subgraph clients["クライアント（画面はすべて public/ を共用）"]
    web["Web<br>静的配信"]
    desktop["Windows / Linux<br>Electron"]
    android["Android<br>WebView"]
  end
  api["Backend REST API<br>Node.js・単一ユーザー認証"]
  db[("SQLite<br>DATA_DIR")]
  web & desktop & android -- "HTTPS + Bearer（CORS）" --> api --> db
```

> [!IMPORTANT]
> バックエンドは **1レプリカ** で運用してください。SQLite・メモリ内セッションのため水平スケールには対応していません。本番の認証情報をHTTPで送らないでください。

## コンテナイメージ

`v*` タグとmainへのpushごとにGHCRへイメージを公開しています。

- `ghcr.io/sanbungi/best-todo-backend`
- `ghcr.io/sanbungi/best-todo-frontend`

タグは `sha-<完全なcommit SHA>`（運用ではこちらを推奨）、`latest`、バージョン（例: `1.2.3`）です。`latest` はタグ時とmainからのビルドで付きます。

バックエンドのコンテナは非rootのnodeユーザー（UID 1000）で動作し、`/data` にSQLiteを保存します。

## 環境変数

| 対象    | 名前                                                  | 内容                                                                                                                                                                                                                           |
| ------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 両方    | `HOST`                                                | 待受アドレス。ローカル既定 `127.0.0.1`、Docker既定 `0.0.0.0`                                                                                                                                                                   |
| 両方    | `PORT`                                                | バックエンド既定 `3000`、フロントエンド既定 `8080`                                                                                                                                                                             |
| Backend | `DATA_DIR`                                            | SQLite保存先。既定 `./data`、Dockerでは `/data`                                                                                                                                                                                |
| Backend | `AUTH_USERNAME`                                       | **必須**。単一ユーザーの名前                                                                                                                                                                                                   |
| Backend | `AUTH_PASSWORD`                                       | **必須**。12文字以上。本番では十分長いランダム値を使用                                                                                                                                                                         |
| Backend | `CORS_ORIGINS`                                        | 許可するフロントエンドのオリジンをカンマ区切りで指定。末尾スラッシュなし。既定はブラウザからのクロスオリジン接続を許可しない                                                                                                   |
| Backend | `SEED_DATA`                                           | `true`のときのみ開発サンプルを投入。既定は無効。productionでは使用不可                                                                                                                                                         |
| Backend | `NODE_ENV`                                            | 本番では `production`（Dockerで設定済み）                                                                                                                                                                                      |
| Backend | `DEMO_MODE`                                           | `true`で公開デモ環境として起動。[デモ環境](#デモ環境を公開する)を参照                                                                                                                                                          |
| Backend | `DEMO_RESET_MINUTES`                                  | デモデータのリセット間隔（分）。1〜1440、既定 `60`                                                                                                                                                                             |
| Backend | `AUTH_SESSION_TTL_HOURS`                              | ログイン維持時間（時間）の初期値。1〜8760、既定 `24`。「サーバー管理」で変更するとそちらを使う                                                                                                                                 |
| Backend | `OPENROUTER_API_KEY`                                  | 食事写真のAI推定に使う専用キー。未設定なら手動入力のみ。[食事記録](meal-estimation.md)を参照                                                                                                                                   |
| Backend | `MCP_ENABLED` / `MCP_PUBLIC_URL` / `MCP_CLIENTS_JSON` | MCPエンドポイント（任意、既定は無効）。[MCP](api.md#mcp-任意)を参照                                                                                                                                                            |
| Backend | `PASSKEY_ORIGIN`                                      | パスキーを結び付けるバックエンドの公開URL（例: `https://api.example.com`）。既定はリクエストの `X-Forwarded-Proto` と `Host` から判定。[パスキー](#パスキー)を参照                                                             |
| Backend | `OGP_ALLOW_PRIVATE`                                   | `true`でリンクカードのOGP取得にプライベートアドレスへの接続を許可。社内サイトのカードが必要なときだけ設定                                                                                                                      |
| Backend | `TRUST_PROXY`                                         | `true`でリバースプロキシが付けた `X-Forwarded-For` の末尾をクライアントのアドレスとして扱う。ログイン失敗の制限をクライアントごとにするため、CapRover などプロキシの後ろでは設定する。プロキシを通さず公開するときは設定しない |

### CORS_ORIGINS に追加するオリジン

使うクライアントのオリジンをすべてカンマで併記します。スキーム・ホスト・ポートを正確に指定してください。

| クライアント       | オリジン                                                  |
| ------------------ | --------------------------------------------------------- |
| Web                | フロントエンドの公開URL（例: `https://todo.example.com`） |
| Windows / Linux 版 | `http://127.0.0.1:17880`                                  |
| Android 版         | `https://todo.local`                                      |

```text
CORS_ORIGINS=https://todo.example.com,http://127.0.0.1:17880,https://todo.local
```

デスクトップ版・Android版はバックエンドを内蔵せず、Web版と同じAPIへログインします。Android版（release）はHTTPのバックエンドに接続できないため、本番バックエンドはHTTPSで公開してください。

## 認証

- ユーザー登録画面はありません。起動時に環境変数から1ユーザーを設定し、パスワードはメモリ内でscryptハッシュとして照合します。変更にはバックエンド再起動が必要です。パスワードは保存しません。
- ログインするとBearerトークンを発行します（有効期間の既定は24時間。「サーバー管理」画面で変更可能）。トークンはブラウザのsessionStorageとlocalStorageに期限まで、セッションはサーバーのメモリ内に保存され、ログアウト・期限切れ・サーバー再起動で無効になります。
- ログイン失敗10回で、そのクライアント（IPアドレス）に60秒の待機制限がかかります。プロキシの後ろで `TRUST_PROXY=true` を設定しないと、全員が同じクライアントとして数えられます。

### パスキー

「サーバー管理」→「パスキー」から登録すると、パスワードの代わりに指紋・顔認証、画面ロック、スマートフォン、セキュリティキーでログインできます。Web・デスクトップ・Androidのどれからでも使えます。

```mermaid
sequenceDiagram
  participant app as アプリ（Web / Electron / Android）
  participant page as バックエンドの /passkey ページ
  participant api as Backend API
  app->>app: verifier を生成し、そのハッシュ（code_challenge）を作る
  app->>page: ブラウザで開く（code_challenge, redirect_uri, state）
  page->>api: パスキーで本人確認（WebAuthn）
  api-->>page: 使い捨てのログインコード
  page->>app: redirect_uri に戻る（code, state）
  app->>api: POST /api/auth/passkey/exchange（code, verifier）
  api-->>app: Bearer トークン
```

- パスキーは**バックエンドのドメイン**（例: `api.example.com`）に保存されます。アプリの画面はそれぞれ別のオリジン（`127.0.0.1:17880`、`todo.local` など）で動くため、パスキーの作成・利用はバックエンドが配信する `/passkey` ページで行い、結果を使い捨てのコードでアプリに返します（OAuthのPKCEと同じ仕組み）。
- Web版は同じタブで移動して戻ります。デスクトップ版・Android版は既定のブラウザで開くので、ブラウザやOSのパスワードマネージャー、スマートフォンでのQRコード認証などがそのまま使えます。戻り先は、デスクトップ版がループバックの `http://127.0.0.1:17880/passkey-callback`、Android版が `com.besttodo.android://passkey` です。
- 戻り先として許可するのは `CORS_ORIGINS` のオリジンとAndroidアプリだけです。コードは2分で失効し、一度しか使えず、アプリだけが持つverifierがないと交換できません。
- バックエンドは**HTTPSのドメイン名**で公開してください。IPアドレスや、localhost以外のHTTPではブラウザがパスキーを使わせません。
- パスキーはドメインに結び付くため、バックエンドのドメインを変えると登録し直しが必要です。リバースプロキシが `X-Forwarded-Proto` を渡さない場合や、内部のホスト名が届く場合は `PASSKEY_ORIGIN` で公開URLを指定してください。
- パスキーはユーザー確認（生体認証・PINなど）付きのものだけを受け付けます。登録は20件まで、デモ環境では登録・削除できません。パスワードでのログインもこれまでどおり使えます。

## データ

本番の新規DBには空の標準リスト「マイタスク」のみ作成します。`SEED_DATA` は未設定または `false` にしてください。既存DBの項目は自動削除しません。

## デモ環境を公開する

`DEMO_MODE=true` で起動すると、誰でも試せる公開デモ環境になります。通常の運用では設定しないでください。

- 起動時と `DEMO_RESET_MINUTES` ごとに全データを削除し、サンプルデータを入れ直します。日付は投入時点の今日を基準にします。ログイン中のセッションはリセット後も有効です。
- 認証情報の既定は `demo` / `demo` です（`AUTH_USERNAME` / `AUTH_PASSWORD` で変更可、12文字の制限なし）。ログイン失敗による待機制限はかかりません。
- `GET /api/demo`（認証不要）が認証情報と次回リセット時刻を返します。ログイン画面はこれを使って認証情報を自動入力し、ログイン後はリセット時刻を表示します。
- セッション設定の変更・他セッションのログアウトはできません（403）。リスト50件・項目1000件を超える追加は拒否します。
- リンクカード（`/api/ogp`）は訪問者ごとに1分30回までです（超えると429）。プロキシの後ろでは `TRUST_PROXY=true` を設定しないと全訪問者で共有されます。
- 全訪問者が同じデータを共有します。永続ディレクトリは不要です。

フロントエンドのURLに `?backend=<バックエンドのURL>` を付けると接続先が入力済みになるので、READMEなどにはこの形で載せると1クリックで試せます。
リンクで指定された接続先をそのブラウザで初めて使うときは、ログイン画面に注意書きを表示し、デモの認証情報以外のパスワードを送る前に確認します。

```text
https://todo-demo.example.com/?backend=https://api-demo.example.com
```

## CapRoverで運用する

1. `todo-backend` / `todo-frontend` の2アプリを作成。
2. Container HTTP Portをバックエンド `3000`、フロントエンド `8080` に設定。
3. バックエンドに永続ディレクトリ `/data` を追加（Named Volume推奨）。ホストディレクトリを使う場合はUID 1000に書き込み権限を付与。
4. バックエンドの環境変数に `AUTH_USERNAME`、`AUTH_PASSWORD`、`CORS_ORIGINS=https://todo.example.com`、`TRUST_PROXY=true` を設定。
5. 両アプリにドメインを設定し、HTTPSを有効化・強制。利用者はフロントエンド画面で `https://api.example.com` にログイン。
6. 各アプリのDeploymentで[イメージ名](#コンテナイメージ)を指定してデプロイ。非公開GHCRの場合はCapRoverにGHCRレジストリ認証（read:packagesを持つ資格情報）を設定します。

Backend URLはブラウザから到達可能な公開URLです。CapRover内部のサービス名は指定しません。

### GitHub Actionsから自動デプロイする

`.github/workflows/deploy.yml` は、mainへのpush（または手動実行）でCI通過後にイメージをGHCRへpushし、CapRoverのApp Tokenでそのcommitの `sha-<SHA>` イメージをデプロイします。

1. 各アプリの Deployment → Method 1: Official CLI で「Enable App Token」を有効にし、トークンを控える。
2. リポジトリの Settings → Environments に `production` を作成し、次のSecretsを登録。

   | Secret                    | 内容                                                             |
   | ------------------------- | ---------------------------------------------------------------- |
   | `CAPROVER_URL`            | CapRoverダッシュボードのURL（例: `https://captain.example.com`） |
   | `CAPROVER_BACKEND_TOKEN`  | バックエンドアプリのApp Token                                    |
   | `CAPROVER_FRONTEND_TOKEN` | フロントエンドアプリのApp Token                                  |

   同じイメージを2つ目のバックエンド（既定のアプリ名 `best-todo-backend-personal`）にもデプロイする場合は、`CAPROVER_PERSONAL_BACKEND_TOKEN` も登録します。未登録ならそのデプロイはスキップされます。アプリ名を変えるときは `CAPROVER_PERSONAL_BACKEND_APP` を設定します。

3. アプリ名が `todo-backend` / `todo-frontend` 以外の場合は、同じ `production` 環境（またはリポジトリ）の Secrets か Variables に `CAPROVER_BACKEND_APP` / `CAPROVER_FRONTEND_APP` を設定（Secretsが優先。Secretsにするとログ上のアプリ名は `***` になります）。
4. GHCRのパッケージが非公開の場合は、CapRoverの Cluster → Docker Registry Configuration に `ghcr.io`（read:packagesを持つPAT）を登録。

デプロイは順番に実行され、前のデプロイの途中で止めることはありません。`production` 環境に承認者を設定すれば、デプロイ前に手動承認を挟めます。

## バックアップ

バックエンドを停止し、`/data` 全体（SQLite/WALを含む）をコピーします。復元先でもnodeユーザーの書き込み権限が必要です。

画面の「サーバー管理」から全リストをCSVでエクスポートすることもできます。サーバーが中身を読めないプライベートリストと、画像、リストのアイコン・色・ピン留めは含みません。これらは `/data` のコピーで残してください。
