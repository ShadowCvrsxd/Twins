# Twins Client — Windows

[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](LICENSE) [![Deploy to VPS](https://github.com/ShadowCvrsxd/Twins/actions/workflows/deploy.yml/badge.svg)](https://github.com/ShadowCvrsxd/Twins/actions/workflows/deploy.yml)

[Main README](README.md) · [Русская версия](README-RU.md)

## Which download do I need?

- `twins-windows-portable.zip` — **Node.js included.** Unzip and run. No install step.
- `twins-windows-node.zip` — **smaller download.** Requires Node.js 22.5+ already installed on the machine.

If unsure, take the portable build.

## Step-by-step setup

1. Download `twins-windows-portable.zip` from the rolling [`windows-latest`](https://github.com/ShadowCvrsxd/Twins/releases/tag/windows-latest) release. Use `twins-windows-node.zip` only if Node.js 22.5+ is already installed.
2. Unzip the archive into a separate folder (do not launch it from inside the zip).
3. Copy `.env.client` to `.env` — one bot on this machine. For two bots, copy it to `.env.twin1` and `.env.twin2` instead.
4. Fill in the fields: `USERNAME`, `PASSWORD`, `MINECRAFT_HOST`, `MINECRAFT_PORT`, `HUB_HOST`, `HUB_PORT`, `BOT_TOKEN`, plus `TWINKS` / `MAIN_ACCOUNT` if needed. `BOT_TOKEN` is issued by the hub.
5. For the Node-required build, run `install.bat` once to install dependencies. **Portable build:** do not run it — `node.exe` and `node_modules` are already included.
6. Run `run_bot1.bat` and/or `run_bot2.bat`. Each launcher uses the bundled `.\node.exe` when present.
7. Check `/status` in Telegram — the bot should appear online. If the connection is refused, open `HUB_PORT` in your firewall.

## Environment example

```
USERNAME=YourMinecraftUsernameOrEmail
PASSWORD=YourMinecraftPassword
MINECRAFT_HOST=5.83.140.251
MINECRAFT_PORT=25809
HUB_HOST=65.108.132.166
HUB_PORT=40316
BOT_TOKEN=your_secret_bot_token_here
MAIN_ACCOUNT=AlexZTI_
TWINKS=AlexZTI_Twin,AlexZTI_Twin1
```

`BOT_TOKEN` is a secret. Never share the filled `.env` file. There is no `BOT_NAME` setting.

## Premium account

To log in with a licensed Microsoft account, add to `.env`:

```
PREMIUM=yes
TG_BOT_TOKEN=your_telegram_bot_token
ADMIN_TG_ID=your_telegram_id
```

On the first start the bot sends a Microsoft link and code to `ADMIN_TG_ID` in Telegram; open the link and enter the code in the browser. After that the token is cached in `auth-cache/<nick>/` and later starts need no confirmation. Without `PREMIUM=yes`, the bot joins offline and uses the in-game `/login` flow. One Microsoft account per nickname.

## Troubleshooting

- `node --version` fails or prints below 22.5 → install Node.js 22.5+ or use the portable build.
- Bot starts but cannot connect → make sure the file is named `.env` (or `.env.twin1`/`.env.twin2` for two bots), not `.env.client` or `.env.txt`.
- Connection refused on the hub → open port `40316` (or the `HUB_PORT` you configured) in your firewall.

## License

GPL-3.0-only. See LICENSE.
