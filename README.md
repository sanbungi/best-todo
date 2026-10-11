<div align="center">

**日本語** | [English](README.en.md)

# ✓ Best ToDo

**タスク・メモ・表・ドキュメントを、ひとつのリストに。**<br>
セルフホストできる、単一ユーザー向けのTo Doアプリ（日本語・英語対応）。

[![CI](https://github.com/sanbungi/best-todo/actions/workflows/ci.yml/badge.svg)](https://github.com/sanbungi/best-todo/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/sanbungi/best-todo?include_prereleases&sort=semver)](https://github.com/sanbungi/best-todo/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Platforms](https://img.shields.io/badge/platform-Web%20%7C%20Windows%20%7C%20Linux%20%7C%20Android-5865f2)

<img src="docs/assets/demo.gif" alt="Best ToDo のデモ：タスク登録、メモ・表の追加、Markdownドキュメントの執筆、検索" width="860">

<sub>21秒ダイジェスト · ▶ <a href="docs/assets/demo.mp4">字幕付きのフルデモ（約95秒）を見る</a></sub>

</div>

## ✨ 機能

タスク・メモ・表・ドキュメントの4種類を、ひとつのリストに混在させて管理できます。

**📝 書く**

- **タスク** — ステップ、期限、詳細メモ、重要、今日の予定
- **ドキュメント** — Obsidianのようなライブプレビューで書けるMarkdown。タスクのメモからワンクリックで作れて、タスクと同じく完了できる
- **すばやい入力** — `Enter` で登録・保存（メモは `Shift + Enter` で改行）

**🔍 探す・整える**

- 全リスト横断の検索
- 期限順の並び替え、ドラッグでの手動並べ替え

**🏠 自分のサーバーで**

- **どこからでも同じデータ** — Web・Windows・Linux・Androidから同じサーバーに接続
- **軽量** — Node.js + SQLiteだけで動作。外部DB不要、Dockerイメージあり
- **持ち出し自由** — CSVでインポート / エクスポート

<img src="docs/assets/screenshot.png" alt="Best ToDo の画面" width="860">

## 📥 入手

| プラットフォーム | 入手方法                                                                     |
| ---------------- | ---------------------------------------------------------------------------- |
| Web              | 自分のサーバーにデプロイ（[セルフホスト](docs/self-hosting.md)）             |
| Windows          | [Releases](https://github.com/sanbungi/best-todo/releases) のインストーラー  |
| Linux            | [Releases](https://github.com/sanbungi/best-todo/releases) の AppImage / deb |
| Android          | [Releases](https://github.com/sanbungi/best-todo/releases) の APK            |

どのクライアントも、ログイン画面で自分のサーバーのURLを指定して接続します。

## 🚀 クイックスタート

Node.js 22.13以降で、手元ですぐに試せます。

```sh
git clone https://github.com/sanbungi/best-todo.git && cd best-todo
npm ci
cp .env.example .env   # ユーザー名・パスワードを変更
npm run dev            # バックエンド（別ターミナルで npm run dev:frontend）
```

http://127.0.0.1:8080 を開き、Backend URLに `http://127.0.0.1:3000` と `.env` の認証情報を入力します。

本番運用は[セルフホストガイド](docs/self-hosting.md)を参照してください。

## 📚 ドキュメント

- [セルフホスト](docs/self-hosting.md) — Docker / CapRover、環境変数、CORS、バックアップ
- [開発ガイド](docs/development.md) — ローカル開発、テスト、デスクトップ / Android のビルド、リリース
- [REST API](docs/api.md) — エンドポイント一覧

## 🤝 コントリビュート

Issue・Pull Requestを歓迎します。始め方は[開発ガイド](docs/development.md#コントリビュート)を参照してください。

## 📄 ライセンス

[MIT](LICENSE)
