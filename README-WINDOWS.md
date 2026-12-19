# Twins Client for Windows

[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](LICENSE) [![Deploy to VPS](https://github.com/ShadowCvrsxd/Twins/actions/workflows/deploy.yml/badge.svg)](https://github.com/ShadowCvrsxd/Twins/actions/workflows/deploy.yml)

[Main README](README.md) · [Русская версия](README-RU.md)

## What is this thing?

Twins lets you control Minecraft accounts from Telegram. A central **hub** on a server relays your commands to small programs called **bots** that run on your Windows PC. This guide gets one of those bots running on your computer. You don't need to know programming.

You need three things:

- **The bot files**, which you download below.
- **A BOT_TOKEN**, which you create yourself in Telegram (Step 5).
- **Minecraft server details**, which you ask the server admin for.

## The #1 mistake: `.env.txt` instead of `.env`

> **Your settings file must be named exactly `.env`.**
> If it is named `.env.txt`, the bot ignores it and nothing works.

Windows hides file extensions by default, so this happens all the time. Step 3 shows how to fix it. Read it before you create the file.

## Which download do I need?

- `twins-windows-portable.zip`: **Node.js is included.** Best choice. Unzip and run. No install step.
- `twins-windows-node.zip`: **smaller file.** Only pick this if Node.js 22.5+ is already installed on your PC.

If you're not sure, take the portable one.

## Step 1. Download the archive

1. Open the release page: https://github.com/ShadowCvrsxd/Twins/releases/tag/windows-latest
2. Scroll down to **Assets**. If the section is collapsed, click the small arrow to expand it.
3. Click **twins-windows-portable.zip**. Your browser saves it into the **Downloads** folder.

A **ZIP** is one file that packs many files inside it, so it's smaller to download. Windows can peek inside a ZIP, but programs can't write files into it properly. You must unpack it first.

## Step 2. Unzip it

1. Open **Downloads** in File Explorer.
2. **Right-click** `twins-windows-portable.zip` → **Extract All...**
3. Choose a folder, for example `Desktop\Twins`, then click **Extract**.
4. Open the folder you just extracted.

**Don't run anything from inside the ZIP.** The bot writes files next to itself when it starts, and that won't work inside a ZIP. Always work in the extracted folder.

## Step 3. Make Windows show file extensions

1. In File Explorer, open the extracted folder.
2. Click the **View** menu at the top.
3. Tick **File name extensions**.

Now you can see the real names. A file that looked like `.env` might actually be `.env.client` or `.env.txt`. This step is what stops the `.env.txt` mistake.

## Step 4. Create your `.env` file

1. In the extracted folder, find `.env.client`.
2. **Right-click** it → **Copy**, then **right-click** → **Paste**. You now have a copy.
3. **Right-click** the copy → **Rename**.
4. Select the whole name, type exactly `.env`, then press **Enter**.
5. If Windows warns about changing the extension, click **Yes**.

Check the result: the file must read `.env` and nothing else. Not `.env.txt`. Not `.env.client`.

If you edit in Notepad, open the file, change the values, and save. Don't use **Save As** with the type **Text Documents (*.txt)**, because that adds `.txt`. Pick **All Files (*.*)** instead.

## Step 5. Fill in each field

Open `.env` in Notepad. Each line is `NAME=value`. Replace the example values with yours.

- `USERNAME`: your Minecraft login name or email. Get it from **your Minecraft account**.
- `PASSWORD`: the password for that account. Get it from **your Minecraft account**.
- `MINECRAFT_HOST`: the address of the server the bot should join. Ask the **server admin**. The example uses `5.83.140.251`.
- `MINECRAFT_PORT`: that server's port. Ask the **server admin**. The example uses `25809`.
- `HUB_HOST`: the hub's address. Ask the **hub admin**. The example uses `65.108.132.166`.
- `HUB_PORT`: the hub's port. Ask the **hub admin**. The example uses `40316`.
- `BOT_TOKEN`: a secret key that lets the bot talk to the hub. **You create it yourself:** send `/resettoken` to the hub bot in Telegram and it replies with your personal token. Copy that token here. The bot will not work without it. If you send `/resettoken` again, the old token stops working, so update it in every bot you connected.
- `MAIN_ACCOUNT`: the nickname of your main account (optional).
- `TWINKS`: twin nicknames separated by commas (optional).

There is **no `BOT_NAME` setting**. Don't look for it.

## Step 6. Copy-paste template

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

Replace every example value. Leave the names on the left exactly as they are.

## Step 7. Run the bot

- For **portable**: don't run `install.bat`. Node.js and all dependencies are already inside.
- For the **node build** (only if Node.js 22.5+ is installed): run `install.bat` **once** before the first launch.
- **Easiest — one file for everything:** double-click `setup-windows.bat`. It checks for winget, installs Git and Node.js only if they are missing, clones the repository into `%USERPROFILE%\Twins`, and runs `npm install`. To **update** later, double-click the same `setup-windows.bat` again — it pulls the latest version and reinstalls dependencies. No commands to type.
  (Advanced: `setup-windows.ps1` can be run from PowerShell with `-InstallDir D:\Twins` to choose another folder.)

Then, in the extracted folder:

1. **Double-click** `run_bot1.bat` for bot 1.
2. **Double-click** `run_bot2.bat` for bot 2, if you set up two.
3. **Double-click** `run_main.bat` for the main account only. Don't start the twin launchers if you only want main.

Each launcher uses the bundled `.\node.exe` when it's present. The main bot starts idle — send `/startmain` to the hub bot in Telegram to connect it to the server.

## Step 8. What success looks like

- A **black console window opens and stays open**. Don't close it. Closing it stops the bot.
- The bot shows up **online** on the Minecraft server.
- The console may scroll text. That's normal.

## Step 9. Verify in Telegram

Send `/status` to the hub bot in Telegram. The bot you just started should be listed as **online**. If it's missing or offline, check the table below.

## If something went wrong

| Cause | Fix |
|---|---|
| The file is named `.env.txt` | Rename it to exactly `.env` (Steps 3 and 4). This is the most common problem. |
| "node is not recognized" or nothing runs | Node.js missing. Use the portable build, or install Node.js 22.5+ and run `install.bat` once. |
| Bot starts but stays offline | Wrong host or port. Confirm `HUB_HOST`, `HUB_PORT`, `MINECRAFT_HOST` and `MINECRAFT_PORT` with the admins. |
| "Connection refused" | The hub port is blocked. Ask the hub admin to open `HUB_PORT` (`40316` in the example) in the firewall. |
| Bot can't log in to the hub | Bad or missing `BOT_TOKEN`. Send `/resettoken` to the hub bot yourself to get a fresh one, then paste it into every bot's `.env`. |

## Premium accounts (optional)

A **Premium** account is a licensed Microsoft account. To use one, add these lines to `.env`:

```
PREMIUM=yes
TG_BOT_TOKEN=your_telegram_bot_token
ADMIN_TG_ID=your_telegram_id
```

On the first start the bot sends a Microsoft link and code to `ADMIN_TG_ID` in Telegram. Open the link and enter the code in your browser. The token is then cached in `auth-cache/<nick>/`, so later starts need no confirmation. Use **one Microsoft account per nickname**.

Without `PREMIUM=yes`, the bot joins offline and uses the in-game `/login` flow.

## The daily player report

Add names to the watchlist with `/watchadd`. At `22:00 Kyiv`, the hub checks who logged in and sends a table with login and logout times. Type `/watchnow` to get the same report immediately. Type `/watchstats` to see how long each name played today — the hub checks the in-game tab list every 3–7 minutes and the total resets at midnight Kyiv time.

## Keep it secret

**Never share your `.env` file or your `BOT_TOKEN`.** They are passwords. Anyone with them can control your bot.

## License

GPL-3.0-only. See [LICENSE](LICENSE).
