# Stock Alert

[![ci](https://github.com/sysean/stock-alert/actions/workflows/ci.yml/badge.svg)](https://github.com/sysean/stock-alert/actions/workflows/ci.yml)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Price-crossing alerts for Chinese A-shares, ETFs and indices. A local daemon polls quotes during trading hours and pings you with a **native macOS notification** the moment a price **crosses** a level you set — one plain sentence, straight into Notification Center: `金健米业：上涨到 14.08 价位，请注意`. On Windows it is a native toast instead. Feishu, Discord and console are optional extras.

Two ways to use it: the `stockalert` CLI, and a local web dashboard (`stockalert ui`).

**中文文档：[README.zh-CN.md](README.zh-CN.md)**

![Dashboard — stock board with the market strip](docs/images/dashboard-stocks.png)

## Features

- **Crossing, not thresholds** — an alert fires on the tick that crosses the level, so a price already sitting above your level stays quiet until it falls back and crosses again.
- **Repeat policies** — `once` (then it retires), `rearm` (fires again after the price pulls back), `every` (re-fires on every crossing, with a cooldown).
- **Stocks, ETFs and indices** — `600519`, `512800`, `000001.SH` all work; each kind is validated against its own source.
- **Intraday preview** — every row carries a miniature session chart: the day's 5-minute bars (stocks, ETFs, exchange indices) or 1-minute bars (concept boards), the previous close as a dashed baseline, the latest price as a dot. The chart is extended by the poll itself, so the line ends at the price you are looking at.
- **Dashboard with a market strip** — major indices, whole-market up/down counts and limit-up/limit-down counts on one 30px row, a stock board and a separate index board.
- **Price-limit awareness** — every level is tagged "reachable today" or "cannot be touched today" from the board's own limit (10% / 20% / 30%, 5% for ST), so a typo like `--at 1500` on a ¥15 stock is obvious before it wastes a day.
- **Native system notifications** — the daemon detects the OS and posts a real system notification, nothing to install: Notification Center on macOS, a toast on Windows. The title is the stock or index name, the body is the one sentence. Console always fires; Feishu and Discord are optional.
- **Failure alarms** — three consecutive quote failures raise an alert; a credentials/permission error raises one immediately and stops polling.

## Screenshots

| CLI | Dashboard: index board |
| --- | --- |
| ![stockalert ls](docs/images/cli-ls.png) | ![Index board](docs/images/dashboard-indexes.png) |

## Notifications

### macOS (the default you actually feel)

On macOS the daemon registers a native notification channel called `mac` automatically — no companion app, no OAuth, no bot. When a level is crossed, macOS delivers a system notification through Notification Center:

- **title** is the stock or index name (`四川长虹`, `上证指数`), **body** is the one plain sentence (`上涨到 9.03 价位，请注意`, plus the note when you set one);
- alert-level messages play the **Glass** sound; skipped and test messages stay silent;
- it is a real Notification Center entry, so a level that fired while you were in a meeting is still waiting for you afterwards.

![macOS system notifications](docs/images/macos-notifications.png)

macOS credits these to `Script Editor`, because they are posted through `osascript` — the name in the title is what tells you which code fired. The message text travels as `argv`, never interpolated into AppleScript, so a Chinese name or a quote inside a note can't break the call. If macOS blocks the notification (permission switched off), confirm it with `stockalert channels test mac` — the send reports the failure instead of silently swallowing it.

Nothing to configure: with no `~/.stock-alert/.env` at all, you still get console output plus these notifications.

### Windows

On Windows the same thing happens with a channel called `windows`: the daemon notices it is running on Windows and posts a native toast through Windows PowerShell (built into Windows 10/11, nothing to install). Title and body are the same as on macOS; alerts play the default notification sound, everything else is silent. The toast is credited to Windows PowerShell. The text reaches PowerShell through environment variables and is inserted as plain text nodes, so it is never parsed as a script or as toast XML. Check it with `stockalert channels test windows`.

### Feishu (optional)

To get alerts in a Feishu (Lark) group, add a **custom bot** to the group and put its webhook in `~/.stock-alert/.env` as `FEISHU_WEBHOOK_URL`. If you turned on the bot's signature check, also set `FEISHU_SECRET`. The `feishu` channel then appears automatically and posts a card: the name as the header (red for up, green for down), the sentence as the body. If you secure the bot with a keyword instead, pick one that the message contains, such as `价位`.

### Discord (optional)

If you want alerts on your phone or in a team channel, put `DISCORD_WEBHOOK_URL` (or `DISCORD_BOT_TOKEN` + `DISCORD_CHANNEL_ID`) in `~/.stock-alert/.env`; the channel then shows up alongside `console` and the system channel. Any single alert can be restricted with `--channel mac` or `--channel discord`.

## Install

### Requirements

- **Node 22+** (`node -v`)
- **pnpm** (`npm install -g pnpm`)
- macOS and Windows get native notifications for free; Linux works but has no system-notification channel

### One command

From the project directory:

```sh
./scripts/install.sh
```

The script checks Node and pnpm, installs dependencies, builds, then links `stockalert` into a global bin directory (preferring the one under `npm prefix -g`, falling back to `~/.local/bin`).

Verify:

```sh
stockalert --help
```

### Common problems

| Symptom | Fix |
| --- | --- |
| `command not found: stockalert` | The global bin directory is not on `PATH`. The installer prints the `export PATH=...` line to add to `~/.zshrc`; reopen the terminal afterwards |
| The command disappears after switching Node versions with nvm | The binary lives in the current Node version's global directory; re-run `./scripts/install.sh` after switching |
| Want a shorter command such as `sa` | Not provided: macOS ships `/usr/sbin/sa` (process accounting) and it collides. Add your own `alias sal=stockalert` |

### Update

```sh
git pull
./scripts/install.sh
stockalert daemon restart      # so the daemon picks up the new build
```

### Uninstall

```sh
stockalert daemon stop
rm "$(which stockalert)"
rm -rf ~/.stock-alert          # optional: alerts, logs and secrets
```

## Quick start

### 1. Secrets (optional, recommended)

It runs with no configuration at all: quotes come from Sina, notifications limited to console and the system channel (macOS / Windows). For Feishu or Discord, or for tushare-backed code validation, put credentials in `~/.stock-alert/.env` (**never commit it**):

```sh
mkdir -p ~/.stock-alert && chmod 700 ~/.stock-alert
cat > ~/.stock-alert/.env <<'ENV'
TUSHARE_TOKEN=your tushare token
DISCORD_WEBHOOK_URL=https://discord.com/api/webhooks/...
FEISHU_WEBHOOK_URL=https://open.feishu.cn/open-apis/bot/v2/hook/...
ENV
chmod 600 ~/.stock-alert/.env
```

| Variable | Purpose |
| --- | --- |
| `TUSHARE_TOKEN` | Validates codes and supplies names when adding an alert; without it the quote source answers instead |
| `DISCORD_WEBHOOK_URL` | Send notifications through a Discord webhook |
| `DISCORD_BOT_TOKEN` + `DISCORD_CHANNEL_ID` | Or send through a Discord bot (the channel id is numeric) |
| `FEISHU_WEBHOOK_URL` | Send notifications through a Feishu (Lark) custom bot |
| `FEISHU_SECRET` | The bot's signing secret, if its signature check is on |

Run `stockalert daemon restart` after editing. Full reference: [configuration](docs/config-reference.md).

### 2. Add the first alert

```sh
stockalert add 600519 --at 1500 --direction up
```

That means "tell me when 贵州茅台 crosses **up** through 1500". The first run starts the daemon in the background and says so; the code is validated as you add it, and an unknown code is rejected on the spot.

### 3. Look and verify

```sh
stockalert ls                       # what you watch, the price, the distance to the level
stockalert channels                 # which channels exist
stockalert channels test discord    # send a test message to Discord
stockalert ui                       # open the dashboard
```

## Daily use

### CLI

| Task | Command |
| --- | --- |
| Add a crossing alert | `stockalert add 600519 --at 1500 --direction up`<br>`stockalert add 000001 --at 11 --direction down` |
| ETF alerts | `stockalert add 512800 --at 0.90 --direction up` (SSE ETFs start with 5; SZSE funds with 15/16/18) |
| Index alerts | `stockalert add 000001.SH --at 3700 --direction up` (indices need the exchange suffix; `000001.SH` is the SSE Composite) |
| Repeating | `--repeat rearm` (again after a pullback), `--repeat every` (every crossing, with `--cooldown`) |
| One channel only | `--channel discord` (all channels when omitted) |
| Watch list | `stockalert ls` (`stockalert watch` refreshes continuously) |
| Alert rules and state | `stockalert alerts` |
| Remove | `stockalert rm 600519 --at 1500` (one level)<br>`stockalert rm 600519` (all levels, drops the stock) |
| Fire history | `stockalert events` |
| Poll interval | `stockalert config set pollIntervalSec 20` (5–3600 seconds, applied immediately) |
| Daemon | `stockalert daemon status \| start \| stop \| restart \| logs` |

Every command documents itself with `-h`, e.g. `stockalert add -h`. Full list: [CLI reference](docs/cli-reference.md).

### Dashboard

```sh
stockalert ui          # http://127.0.0.1:19480 by default, opens the browser, Ctrl-C to stop
stockalert ui          # run it again with the dashboard already open: no error, just opens the tab
```

- **Market strip**: the SSE Composite, SZSE Component, ChiNext, CSI 300, STAR 50, SSE 50 and CSI 500, plus whole-market up / down / flat counts and limit-up / limit-down counts. One 30px row; the counts are a full-market sweep cached for 30 seconds and left as-is outside trading hours.
- **Stocks (and ETFs)**: one row per code with a `分时` session chart and a price ladder showing the nearest level and the distance in percent. Levels within 1% are marked "接近触发"; each level says whether today's limit allows it to be touched. Codes whose levels are all out of reach are pushed to the bottom.
- **Indices**: index alerts live on their own board, never mixed with stocks. Indices have no price limits, so the reachability tag is omitted. The picker there also lists concept boards (types `PCB`, `CPO` to filter), so a theme like PCB or CPO can be watched and alerted exactly like an index.
- **Alerts, events, channels, logs**: add or remove levels, toggle them, read fire and error history, send test messages, tail the daemon log.
- The poll-interval dropdown in the header sets 5–60 seconds.
- Shortcuts: `N` add, `/` search, `1`–`6` switch boards, `R` refresh.
- The status bar carries a GitHub link back to this repository.
- The add dialog asks for the target type first: **stock / ETF** takes a code, **index** picks from a dropdown.

## What you can watch

| Kind | Format | Examples |
| --- | --- | --- |
| Stock | 6 digits, optional suffix | `600519`, `000001.SZ`, `300750`, `430047.BJ` |
| ETF / LOF | 6 digits (prefix decides the exchange) | `512800` → `512800.SH`, `159915` → `159915.SZ`, `161725` → `161725.SZ` |
| Index | must carry the suffix | `000001.SH` 上证指数, `399001.SZ` 深证成指, `399006.SZ` 创业板指, `000300.SH` 沪深300, `000688.SH` 科创50, `000016.SH` 上证50, `000905.SH` 中证500 |
| Concept board | `BK` + four digits | `BK0877` PCB, `BK1128` CPO概念 — any of the ~570 Eastmoney boards |

## When it checks

- Only during **A-share trading hours** (trading days 09:15–11:30 and 13:00–15:00), at the configured interval. Outside them it does a light check every 60 seconds and fetches no quotes.
- A quote is fetched, the crossing is evaluated against the previous tick, then the alert either fires or stays armed.
- Three consecutive quote failures send you one alert; a source reporting missing credentials sends an alert immediately and stops polling until `stockalert daemon restart`.

## Where the data lives

Everything is in `~/.stock-alert/`: alerts and state (`stock-alert.db`), logs (`logs/`), secrets (`.env`), control-plane token (`daemon.token`). Only the latest quote per code is cached — there is no price history. Details: [configuration](docs/config-reference.md) and [architecture](docs/architecture.md).

## Docs

- [CLI reference](docs/cli-reference.md)
- [Configuration](docs/config-reference.md)
- [Architecture](docs/architecture.md)
- [Dashboard design spec](docs/ui-design-spec.md)
- [Implementation plan](docs/plans/2026-10-07-stock-alert-mvp.md) and [progress](docs/PROGRESS.md)
- [中文文档](README.zh-CN.md)

The reference docs are in Chinese.

## Development

```sh
pnpm install
pnpm test                      # everything must be green
pnpm -r exec tsc --noEmit      # type check
pnpm -r build                  # build daemon and CLI
```

Conventions live in [AGENTS.md](AGENTS.md): TDD, one task per commit, tests never touch the real network, `packages/core` never depends on an adapter.
