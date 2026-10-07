# 进度与续做记录

> 更新：2026-10-07 23:10（CST）。真相以 `git log --oneline` + `docs/plans/2026-10-07-stock-alert-mvp.md` 为准。

## 状态

**MVP 已可用**（daemon + CLI 全链路通）。`pnpm test` 167 用例全绿，`tsc` 无错。

- T1–T27 全部完成。
- 计划外但必需的两步（已做）：控制面支持实时 provider；`app.ts` 把配置/存储/数据源/通知/调度/控制面装配成 daemon，`main.ts` 为 `stockalertd` 入口（tsup 打包，迁移 SQL 复制到 `dist/migrations`）。
- CLI 已有：`daemon status|start|stop|restart|logs`、`add`、`rm`、`alerts`、`ls`、`watch`、`events`、`channels [test]`、`--no-autostart`、`--json`、`NO_COLOR`（对应 T28–T32、T34，以及 T33 的 events/channels）。
- **Web 仪表盘** `sa ui`（计划外新增，用户要求）：`packages/cli/ui/`（纯 HTML/CSS/JS，无新依赖）+ `src/ui-server.ts`（静态服务 + 注入 token 的 `/api/*` 代理，校验 Host/Origin，只放行 health/status/quotes/watchlist/alerts/events/channels）。页面：盯盘（价位标尺）/提醒/事件/渠道 + 添加提醒对话框，支持深色、手机宽度。`model.js` 是页面与测试共用的纯逻辑。
- 默认轮询间隔已改为 **30s**。
- 新浪行情已真网冒烟通过（`600519.SH`/`000001.SZ`，GBK 名称、昨收、时间戳均正确）。

## 还没做

- **T33 剩余**：`sa source test <code>`、`sa config get|set`（控制面没有对应端点，需要先定方案）。
- **T35** e2e：`packages/daemon/test/e2e.test.ts`（目前 `app.test.ts` 已覆盖 add→穿越→通知，T35 可在其上补进程级用例）。
- **T36** 文档：`architecture.md` / `cli-reference.md` / `config-reference.md` / README 快速上手。
- **T37** 真实验收：需要 Discord 凭据（`DISCORD_WEBHOOK_URL`，或 `DISCORD_BOT_TOKEN`+`DISCORD_CHANNEL_ID`）写进 `~/.stock-alert/.env`，并在交易时段实测一次触发。
- 分支 `wip/phase5-t25` 内容已并入 main，可删。

## 使用

```bash
pnpm install && pnpm -r build
node packages/cli/dist/main.js add 600519 --at 1500 --direction up   # 自动拉起 daemon
node packages/cli/dist/main.js ls
node packages/cli/dist/main.js ui          # 打开 Web 仪表盘 http://127.0.0.1:19480
# 想直接敲 sa：cd packages/cli && pnpm link --global
```

数据目录 `~/.stock-alert/`：`stock-alert.db`、`daemon.pid`、`daemon.token`（0600）、`logs/`、`.env`、`config.json`。

## 已知坑（别回退）

- `uiAssetsDir` 可能带结尾斜杠，静态服务里要先 `resolve()` 再做路径越界检查。

- `daily` 必须带日期范围并按 `trade_date` 取最新一行。
- `rt_min` 真实字段是 `ts_code,freq,time,open,close,high,low,vol,amount`（没有 `price`/`pre_close`）。
- 所有 `defaultHttpClient` 都带 `AbortSignal.timeout`（10s）。
- Discord webhook URL 白名单：`discord.com`/`discordapp.com` 及子域 + 路径含 `/api/webhooks/`。
- 包边界用 `package.json` 的 `exports`，不要用 tsconfig `paths` 指到别的包的 `src`。
- 打包时 workspace 包导出的是 `.ts`，必须 `noExternal: [/^@stock-alert\//]`；`better-sqlite3` 保持 external 且要在 daemon 包自己的 dependencies 里。
- 系统类告警（连续失败）复用 `AlertNotification`，`price/level` 用占位 0、`code='system'`。
- `HOME` 为空串时必须回退 `homedir()`（用 `||` 不是 `??`），否则数据目录会落到当前目录。
