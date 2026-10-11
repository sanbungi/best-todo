<div align="center">

**English** | [日本語](README.ja.md)

# ✓ Best ToDo

**Tasks, memos, tables and documents — all in one list.**<br>
A self-hostable, single-user to-do app with an English and Japanese UI.

[![CI](https://github.com/sanbungi/best-todo/actions/workflows/ci.yml/badge.svg)](https://github.com/sanbungi/best-todo/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/sanbungi/best-todo?include_prereleases&sort=semver)](https://github.com/sanbungi/best-todo/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Platforms](https://img.shields.io/badge/platform-Web%20%7C%20Windows%20%7C%20Linux%20%7C%20Android-5865f2)

<img src="docs/assets/demo.gif" alt="Best ToDo demo: adding tasks, memos and tables, writing a Markdown document, and searching" width="860">

<sub>21-second digest · ▶ <a href="docs/assets/demo.mp4">Watch the full demo with captions (about 95 seconds, Japanese)</a></sub>

</div>

## ✨ Features

Mix four kinds of items — tasks, memos, tables and documents — in a single list.

**📝 Write**

- **Tasks** — steps, due dates, detailed notes, importance, and today's plan
- **Documents** — Markdown with an Obsidian-like live preview. Create one from a task's notes in one click, and complete it just like a task
- **Fast input** — `Enter` to add or save (`Shift + Enter` for a new line in memos)

**🔍 Find and organize**

- Search across all lists
- Sort by due date, or reorder by drag and drop

**🏠 On your own server**

- **Same data everywhere** — connect to the same server from Web, Windows, Linux and Android
- **Lightweight** — runs on just Node.js + SQLite. No external database, Docker image available
- **Your data stays portable** — CSV import / export

<img src="docs/assets/screenshot.png" alt="Best ToDo screenshot" width="860">

## 📥 Download

| Platform | How to get it                                                                  |
| -------- | ------------------------------------------------------------------------------ |
| Web      | Deploy to your own server ([self-hosting](docs/self-hosting.md))               |
| Windows  | Installer from [Releases](https://github.com/sanbungi/best-todo/releases)      |
| Linux    | AppImage / deb from [Releases](https://github.com/sanbungi/best-todo/releases) |
| Android  | APK from [Releases](https://github.com/sanbungi/best-todo/releases)            |

Every client connects by entering your server's URL on the login screen.

## 🚀 Quick start

Try it locally with Node.js 22.13 or later.

```sh
git clone https://github.com/sanbungi/best-todo.git && cd best-todo
npm ci
cp .env.example .env   # change the username and password
npm run dev            # backend (run npm run dev:frontend in another terminal)
```

Open http://127.0.0.1:8080 and enter `http://127.0.0.1:3000` as the Backend URL, along with the credentials from `.env`.

For production, see the [self-hosting guide](docs/self-hosting.md).

## 📚 Documentation

The guides below are written in Japanese.

- [Self-hosting](docs/self-hosting.md) — Docker / CapRover, environment variables, CORS, backups
- [Development guide](docs/development.md) — local development, tests, desktop / Android builds, releases
- [REST API](docs/api.md) — endpoint reference

## 🤝 Contributing

Issues and pull requests are welcome. See the [development guide](docs/development.md#コントリビュート) to get started.

## 📄 License

[MIT](LICENSE)
