# AGENTS.md

エージェント（Claude Code / codex など）向けの作業メモ。開発環境の詳細は [docs/development.md](docs/development.md)。

## リリース手順

バージョンはタグだけで決まる。`package.json` の `version` は書き換えない。CI がタグの値を `package.json` と Android の versionName/versionCode に入れてビルドするが、その変更はコミットしない。

1. main を push し、`Build` workflow が緑になったことを確かめる（`gh run list --branch main --limit 3`）。
2. タグを付けて push する。
   ```sh
   git tag v0.1.8 && git push origin v0.1.8          # 正式版
   git tag v0.1.8-beta.1 && git push origin v0.1.8-beta.1   # ベータ（GitHub の prerelease になる）
   ```
3. `gh run watch` で `Build` を見届ける。release ジョブが GitHub Release を作り、次のアセットを添付する。
   - `best-todo-setup-{ver}.exe` と `latest.yml`（Windows）
   - `*.AppImage` と `*.deb`、`latest-linux.yml`（Linux）
   - `best-todo-{ver}.apk`（Android）
   - `SHA256SUMS`
4. `gh release view v0.1.8` でアセットがそろっていることを確かめる。

### 失敗しやすいところ

- **Android の署名鍵**: タグのビルドでは Secret `ANDROID_KEYSTORE_BASE64` / `ANDROID_KEYSTORE_PASSWORD` / `ANDROID_KEY_ALIAS` が必須。無ければ android ジョブが止まる。debug 鍵で署名した APK は、利用者の端末で上書き更新できなくなるため。
- **アセット名は自己更新の契約**: Android アプリは `releases/download/v{ver}/best-todo-{ver}.apk` と、同じリリースの `SHA256SUMS` を取りに行く。名前を変えると更新が壊れる。release ジョブがリリースを作る前にこれを確かめている。
- **タグを打ち直さない**: 一度公開したバージョンは、利用者が既に取得しているかもしれない。直しが要るときは、次の番号（`-beta.2`、パッチ +1）で出す。
- **プレリリースの versionCode**: Android の versionCode は `major*10000+minor*100+patch` で、`-beta.N` は正式版と同じ値になる。アプリ内更新は versionName（semver）で新旧を比べるので問題ない。

## 自己更新の仕組み（どこで何を見るか）

| 対象                            | 確認                                                 | インストール                                                                           |
| ------------------------------- | ---------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Windows (NSIS) / Linux AppImage | electron-updater（`latest*.yml`）                    | 自動ダウンロード → 「再起動して更新」                                                  |
| Linux .deb                      | 同上（`package-type` が `deb`）                      | pkexec などで `dpkg -i`。権限昇格の手段が無ければ通知だけ                              |
| Android                         | `HEAD /releases/latest`。ベータ設定時は Releases API | APK をダウンロード → SHA256・パッケージ名・署名・versionName を検証 → PackageInstaller |

- 「ベータ版を受け取る」がオフのときは、prerelease を拾わない（GitHub の `/releases/latest` に prerelease は含まれない）。
- electron-updater は、ベータ時に `beta-linux.yml` を探し、無ければ `latest-linux.yml` を読む。electron-builder は GitHub provider ではベータでも `latest*.yml` を出力するので、それで足りる。

### 更新をテストする手順

自己更新のコードは v0.1.8 以降に入っている。それより古い版はリリースページを案内するだけ。

1. ベータ A（例 `v0.1.8-beta.1`）を出し、端末に**手動で**入れる。最初だけ必要。Android は、入っている APK が別の鍵で署名されていると上書きできないので、その場合は一度アンインストールする。
2. 設定 → アプリ → 「ベータ版を受け取る」をオンにする。
3. ベータ B（`v0.1.8-beta.2`）を出す。
4. 「アップデートを確認」を押し、ダウンロードの進捗、インストール、再起動後のバージョンを確かめる。
   - .deb: 管理者のパスワードを求められる。キャンセルすると、リリースページを案内するダイアログが出る。
   - Android: 初回は「不明なアプリのインストール」の許可画面が出る。
5. 問題が無ければ正式版（`v0.1.8`）を出す。ベータを入れた端末にも、正式版への更新が届く。

## テスト

```sh
npm test                                  # unit / frontend / API / E2E
xvfb-run -a npm run test:desktop          # ポート 17880 を使う。インストール済みの Best ToDo を終了してから
cd android && ./gradlew testDebugUnitTest assembleDebug
```
