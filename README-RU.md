# Twins Bot Framework — русская версия

[English version](README.md) · [Клиент для Windows](README-WINDOWS.md) · [Архитектура](TWINS_ARCHITECTURE.md)

Распределённый фреймворк управления несколькими Minecraft-аккаунтами («twins») из одного Telegram-окна. Центральный хаб на VPS передаёт команды и чат удалённым клиентским ботам на Mineflayer, поэтому все аккаунты можно запускать, наблюдать и дублировать чат из одного окна.

[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](LICENSE) [![Node](https://img.shields.io/badge/Node-%E2%89%A522.5-brightgreen.svg)](https://nodejs.org) [![Deploy to VPS](https://github.com/ShadowCvrsxd/Twins/actions/workflows/deploy.yml/badge.svg)](https://github.com/ShadowCvrsxd/Twins/actions/workflows/deploy.yml)

## Быстрый старт

Установи зависимости, затем запусти сначала хаб, потом нужные интерфейсы и ботов:

```
npm install
npm run hub
npm run chat
npm run bot1   # Твин 1 (bot.js)
npm run bot2   # Твин 2 (bot-2.js)
npm run main   # главный аккаунт (bot-main.js)
```

Для Windows есть готовые сборки в релизе [`windows-latest`](https://github.com/ShadowCvrsxd/Twins/releases/tag/windows-latest): [twins-windows-portable.zip](https://github.com/ShadowCvrsxd/Twins/releases/download/windows-latest/twins-windows-portable.zip) (со включённым Node.js) и [twins-windows-node.zip](https://github.com/ShadowCvrsxd/Twins/releases/download/windows-latest/twins-windows-node.zip) (нужен установленный Node.js).

## Возможности

- **Управление командами Telegram** — привязка твинов и мейна, запуск/остановка, чат, спам, автокликер и другое через команды хаба.
- **Дублирование чата каждым твином с автопереключением** — если у твина включён поток, но он ушёл офлайн, хаб пропускает чат через одобренного «брата» того же владельца с выключенным потоком; при возврате оригинала дублирование возвращается к нему. Решение принимается в `relayChatToTelegram` (`utils.js`).
- **Поток мейн-аккаунта** — дублирование чата мейна (только упоминания или весь чат через `/mainstreamallon`). Входящие ЛС (`✉️`) поминают владельца через хаб-бота.
- **Авто-респект** — `/autorepon` / `/autorepoff` для каждого твина; кулдаун парсится из сообщений сервера (`parseCooldown`).
- **Планировщик спама** — повторяющиеся сообщения по алиасу (`/addspam`, `/delspam`, `/spamlist`, `/stopspam`).
- **Пересылка медиа из Telegram** — GIF загружаются на uguu.se; при недоступности хаб отдаёт файл сам через `MEDIA_BASE_URL/media/<name>.<ext>`. mp4 конвертируются в GIF через ffmpeg (до 15 с / 480 px / 15 fps).
- **Watchdog переподключения** — клиентские боты следят за WebSocket-мостом и перезаходят на сервер после обрывов.
- **`/status`** — одна команда показывает всех привязанных ботов и их статус.
- **Ежедневный отчёт по игрокам** — список через `/watchadd`, `/watchdel`, `/watchlist` (добавление и удаление принимают несколько ников за раз); в 22:00 Kyiv хаб опрашивает сервер командой `/online <ник>` через онлайн-бота и присылает таблицу: кто заходил в этот день и во сколько. `/watchnow` вызывает отчёт вручную. Между запросами — случайная пауза 10–15 с.
- **Учёт времени в игре** — хаб раз в 3–7 минут смотрит таблист watch-ботов и накапливает, сколько времени каждый ник из списка провёл в игре за сегодня; `/watchstats` показывает итог по никам в часах и минутах (сбрасывается в полночь Kyiv). Это отдельно от `/watchnow`: ежедневный отчёт показывает время с логина из `/online`, а `/watchstats` — накопленное время из опросов таблиста.

## Архитектура

Подробности в [TWINS_ARCHITECTURE.md](TWINS_ARCHITECTURE.md):

- **Хаб и API-шлюз (порт 8089)** — `tg-hub.js` поднимает HTTP API и WebSocket-сервер, маршрутизируя между Telegram и удалёнными ботами.
- **Telegram-интерфейсы** — `tg-hub.js` (управление + шлюз) и `tg-chat-bot.js` (чат-бот, шлёт команды на `http://localhost:8089/command`).
- **Удалённые боты** — `bot.js`, `bot-2.js`, `bot-main.js`: экземпляры Mineflayer, подключённые к мосту хаба.
- **Авторизация** — клиенты и API аутентифицируются bearer-токенами по реестру хаба; креды Minecraft остаются на клиентских машинах.
- **Разделение** — никаких файловых очередей и опросов БД для команд реального времени; всё идёт через мост 8089.

```mermaid
flowchart LR
  TG["Telegram"] --> HUB["Хаб + шлюз<br/>tg-hub.js :8089"]
  CHAT["Чат-бот<br/>tg-chat-bot.js"] --> HUB
  HUB --> B1["bot.js / bot-2.js<br/>клиенты"]
  HUB --> BM["bot-main.js<br/>мейн"]
  HUB --> DB[("Хранилище<br/>db.js")]
```

## Требования

- **Node.js ≥ 22.5 рекомендуется** — хранилище использует встроенный `node:sqlite` (`db.js`); на старых версиях включается JSON-fallback.
- **ffmpeg** (необязательно) — нужен на хабе для конвертации mp4 в GIF.

## Установка

```
npm install
```

## Настройка

Скопируй шаблоны и заполни данные:

```
cp .env.client .env          # клиентская машина (бот)
cp .env.twin.example .env    # шаблон твина на стороне хаба
```

Никогда не коммить настоящие `.env*`; ориентир — закоммиченные шаблоны `.env.example`, `.env.twin.example`, `.env.client`.

### Переменные окружения

| Переменная | Кто использует | Назначение |
|---|---|---|
| `TG_BOT_TOKEN` | хаб, боты | Токен Telegram-бота хаба. |
| `TG_CHAT_BOT_TOKEN` | чат-бот, хаб | Отдельный токен для `tg-chat-bot.js`, чтобы не делить `getUpdates`. |
| `HUB_API_TOKEN` | хаб, чат-бот | Bearer-токен HTTP API на порту 8089 (`/state`, `/command`). |
| `HUB_PORT` | хаб, боты | Порт HTTP/WebSocket-шлюза (по умолчанию `8089`). |
| `HUB_WS_URL` | боты | Полный URL WebSocket хаба; перекрывает `HUB_HOST`/`HUB_PORT`. |
| `HUB_BIND` | хаб | Адрес биндинга; `127.0.0.1` при проксировании через nginx/TLS. |
| `MEDIA_BASE_URL` | хаб | Публичный базовый URL хаба для раздачи медиа. |
| `TWINKS` | боты | Ники твинов через запятую, которыми управляет этот клиент. |
| `MAIN_ACCOUNT` | боты | ник главного аккаунта. |
| `DEBUG_WS` | боты | `1` — подробный дамп WS-команд в лог. |
| `PREMIUM` | боты | `yes`/`true`/`1` — вход через лицензионный Microsoft-аккаунт. При первом входе ссылка и код приходят в Telegram на `ADMIN_TG_ID` через `TG_BOT_TOKEN`; дальше токен кэшируется в `auth-cache/<ник>/`. Один Microsoft-аккаунт на ник. |
| `DB_PATH` | `db.js` | Путь к SQLite-БД (по умолчанию `twins.db`). |
| `DB_JSON_PATH` | `db.js` | Путь к JSON-fallback (по умолчанию `twins_store.json`). |
| `USER_SYSTEMD` | хаб | `true` — `/startmain`/`/stopmain` используют `systemctl --user`. |

Клиентские переменные из шаблонов: `USERNAME`, `PASSWORD`, `MINECRAFT_HOST`, `MINECRAFT_PORT`, `HUB_HOST`, `BOT_TOKEN`, плюс перечисленные выше. Хаб-сторона также несёт `ADMIN_TG_ID`.

**Предупреждение один раз:** если `TWINKS` или `MAIN_ACCOUNT` не заданы, соответствующая функция отключается с однократным предупреждением в консоли (геттеры в `utils.js`). Хардкод-ников больше нет.

## Команды запуска

| Команда | Что делает |
|---|---|
| `npm run hub` | Центральный хаб и шлюз 8089 (`tg-hub.js`). |
| `npm run chat` | Чат-бот (`tg-chat-bot.js`). |
| `npm run main` | Бот главного аккаунта (`bot-main.js`). |
| `npm run bot1` | Твин 1 (`bot.js`). |
| `npm run bot2` | Твин 2 (`bot-2.js`). |
| `npm run vote` | Воркер капч на Gemini (`vote.js`), нужен `GEMINI_API_KEY`. |
| `node auto_vote.js` | Отдельный пайплайн автоголосования HotMC. |

## Справочник команд Telegram

### Команды хаба (`tg-hub.js`)

| Команда | Описание |
|---|---|
| `/start` | Главное меню и список команд. |
| `/addmain <ник>` / `/delmain <ник>` | Привязать / отвязать мейн-бота. |
| `/addtwin <ник>` (`/link`) / `/deltwin <ник>` (`/removetwin`) | Привязать / отвязать твина. |
| `/resettoken` | Перевыпустить токен бота. |
| `/alias <бот> <алиас>` / `/unalias <алиас>` | Задать / удалить алиас. |
| `/starttwin <алиас>` (`/on`) / `/stoptwin <алиас>` (`/off`) | Запустить / остановить твина. |
| `/startmain` (`/mainon`) / `/stopmain` (`/mainoff`) | Запустить / остановить свой мейн; админ может указать ник: `/startmain <ник>`. |
| `/status` (`/list`) | Список ботов и их статус. |
| `/chat <алиас> <текст>` | Отправить сообщение в игровой чат. |
| `/players <бот>` (`/tab`) | Список игроков онлайн. |
| `/watchadd <ник> [ник...]` / `/watchdel <ник> [ник...]` / `/watchlist` / `/watchnow` | Массовое добавление/удаление ников, список и ручной вызов отчёта. |
| `/watchstats` | Наигранное время за сегодня по каждому нику из списка. |
| `/pos <алиас>` | Координаты твина. |
| `/meowon`, `/meowoff`, `/meowcd` | Мяуканье и его кулдаун. |
| `/autorepon` / `/autorepoff` | Авто-респект вкл/выкл. |
| `/autoclickon` / `/autoclickoff` | Автокликер вкл/выкл. |
| `/setswing <алиас> <мс\|auto>` | Тайминг удара. |
| `/spamlist`, `/addspam`, `/delspam`, `/stopspam` | Планировщик спама. |
| `/mainstreamon` / `/mainstreamoff` | Дублирование чата мейна (только упоминания). |
| `/mainstreamallon` / `/mainstreamalloff` | Весь чат мейна вкл/выкл. |
| `/voice <1\|2> <on\|off\|reconnect\|channel\|status>` | Управление Discord-голосом. |
| `/dropall <ник\|алиас>` | Выбросить весь инвентарь твина. |
| `/gentoken <ник>` | Выдать токен бота (только админ; обработчик, не в меню). |
| `/lock` (`/adminlock`) / `/unlock` (`/adminunlock`) | Блокировать / разблокировать регистрацию (админ). |
| `/users` (`/adminusers`) | Список юзеров: твинки и мейны (админ). |
| `/testserver` (`/movetest`) / `/mainserver` (`/prodserver`) | Переключить на тестовый / основной сервер (админ). |

### Команды чат-бота (`tg-chat-bot.js`)

| Команда | Описание |
|---|---|
| `/setchat` | Выбрать бота-отправителя (`/setchat <1\|2\|main>`). |
| `/start` | Меню / помощь. |
| `/globalon` / `/globaloff` | Глобальное дублирование вкл/выкл. |
| `/streamon` (`/chaton`) / `/streamoff` (`/chatoff`) | Поток чата твина вкл/выкл. |
| `/display` (`/mode`) | Переключить режим отображения. |
| `/status` (`/list`) | Текущий статус потоков. |

## Тестирование

Перед каждым коммитом прогоняй весь набор (20 тестовых файлов):

```
for f in test/*.test.js; do DB_PATH=/tmp/x-$f.db node "$f"; done
```

## Резервные копии

Ежедневный бэкап `twins.db` и `twins_store.json`, последние 14 копий в `backups/`:

```
cp systemd/twins-backup.service systemd/twins-backup.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now twins-backup.timer
```

Путь `ExecStart` в `twins-backup.service` должен совпадать с каталогом деплоя.

## TLS (необязательно, nginx + nip.io)

`nip.io`/`sslip.io` — бесплатный wildcard DNS, резолвящий IP из имени хоста.

1. `apt-get install -y nginx certbot python3-certbot-nginx`
2. nginx: `server_name <IP>.nip.io`; `nginx -s reload`
3. `certbot --nginx -d <IP>.nip.io`
4. В блоке 443 проксируй на локальный хаб с `Upgrade`/`Connection`:
   ```
   proxy_pass http://127.0.0.1:8089;
   proxy_http_version 1.1;
   proxy_set_header Upgrade $http_upgrade;
   proxy_set_header Connection "upgrade";
   proxy_set_header Host $host;
   ```
5. Окружение: хаб — `HUB_BIND=127.0.0.1` и `MEDIA_BASE_URL=https://<IP>.nip.io`; клиенты — `HUB_WS_URL=wss://<IP>.nip.io`
6. `ufw deny 8089; ufw allow 443,80/tcp`
7. Перезапусти хаб и клиентов ОДНОВРЕМЕННО — после `HUB_BIND` клиенты на `ws://` отвалятся.

Откат: убери `HUB_BIND` → порт 8089 снова открыт.

## Windows-сборка: пошаговая настройка

С нуля? Открой [подробное руководство](README-WINDOWS.md): там объяснены скачивание, распаковка, `.env` и токены с самого начала.

1. Скачай `twins-windows-portable.zip` из релиза [`windows-latest`](https://github.com/ShadowCvrsxd/Twins/releases/tag/windows-latest). Меньшая сборка `twins-windows-node.zip` требует установленный Node.js 22.5+.
2. Распакуй в отдельную папку и запускай оттуда, не изнутри архива.
3. Скопируй `.env.client` в `.env` (для двух ботов: `.env.twin1` и `.env.twin2`) и заполни поля. **Имя должно быть точно `.env`, не `.env.txt`.** `BOT_TOKEN` создай сам: отправь хаб-боту команду `/resettoken` в Telegram и скопируй полученный токен.
4. Portable-сборка: не запускай `install.bat`, зависимости и `node.exe` уже внутри. Сборка с Node.js: запусти `install.bat` один раз.
5. Двойной клик по `run_bot1.bat` и/или `run_bot2.bat` для твинов либо по `run_main.bat` только для мейна. Батник сам использует `.\node.exe`, если он есть; мейн стартует в ожидании — отправь `/startmain`, чтобы он подключился.
6. `/status` в Telegram покажет, что бот онлайн. Если соединение отклонено, попроси администратора открыть `HUB_PORT` в файрволе.

Для лицензионного аккаунта добавь в `.env`: `PREMIUM=yes`, `TG_BOT_TOKEN`, `ADMIN_TG_ID`. Подробности, таблица «если что-то не так» и объяснения полей: [README-WINDOWS.md](README-WINDOWS.md).

## Лицензия

GPL-3.0-only. См. [LICENSE](LICENSE).
