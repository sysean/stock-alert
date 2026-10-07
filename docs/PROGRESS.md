# 进度与续做记录

> 生成时间：2026-10-07 22:51（CST）。本文件是给"下次接手"用的快照：真相以 `git log --oneline` + `docs/plans/2026-10-07-stock-alert-mvp.md` 为准。

## 一句话状态

计划 37 个任务（T1–T37），**已完成 24 个**（T1–T24，`main` 分支），**T25 的工作已写完且全绿但未提交**（在分支 `wip/phase5-t25`），**T26–T37 未开工**。

## 数字快照

- 分支：`main` = `f2bc6a8 feat: add run once polling loop`，工作区干净，28 个 commit
- 另一分支：`wip/phase5-t25` = `3c7fd4d wip: uncommitted T25 control plane work (tsc clean, 98 tests green)`
- 验证：`pnpm -r exec tsc --noEmit` 通过；`pnpm test` = **23 文件 / 98 用例全绿**（在 `wip/phase5-t25` 上跑的）
- 仓库位置：`~/Documents/code/stock/stock-alert`（2026-10-07 从 `~/stock-alert` 整目录 `mv` 过来，`~/Documents` 的 TCC 已放行；`.git` 与 `node_modules` 相对软链都完好，无需重装）

## 已完成（T1–T24）

- **Phase 0–1** 骨架 + 领域层：pnpm workspace 五包、`core` 端口、`normalizeCode`、穿越状态机（`up`/`down`、`once`/`every`/`rearm`）、陈旧/无效行情跳过
- **Phase 2** 存储：`openStorage` + 迁移 001、`AlertRepository` + alert_state、`QuoteCacheRepository` / `EventRepository` / `DeliveriesRepository`、`KvRepository`
- **Phase 3** 数据源：契约测试 + `FakeSource`、`SinaSource`（主实时源，GBK + Referer + 50 只切批 + 行情自带时间戳）、`TushareSource`（`stock_basic` 24h 缓存 / `trade_cal` 当日缓存 / `daily`）、源注册表 + 角色路由（`rt_min` 默认关闭，`rt_k` 直接抛错）
- **Phase 4** 通知：`NotifierRegistry` + `ConsoleNotifier`、`DiscordNotifier`（webhook|bot 两种 transport）、退避重试 + `deliveries` 落账
- **Phase 5 部分**：T22 配置加载（四级优先级 + zod）、T23 市场时段 + 交易日历缓存、T24 `runOnce` 轮询核心

## 在飞：T25（未提交，需先决定怎么落地）

分支 `wip/phase5-t25` 上已有：

| 文件 | 行数 | 说明 |
|---|---|---|
| `packages/daemon/src/control-plane.ts` | 546 | 控制面 HTTP 服务器 + bearer 鉴权（新） |
| `packages/daemon/test/control-plane.test.ts` | 259 | 其单测（新） |
| `packages/core/src/storage/watchlist.ts` | 69 | `WatchlistRepository`（新） |
| `packages/core/test/watchlist-repository.test.ts` | 42 | 其单测（新） |
| `packages/core/src/storage/index.ts` | +2 | 导出 watchlist |
| `packages/daemon/src/index.ts` | +9 | 导出 control-plane |

**注意**：我（Hermes）只确认了"`tsc` 通过 + 98 用例全绿"，**没有逐条核对接口面是否覆盖计划 179–182 行的全部端点**（health/status/quotes/watchlist/alerts/events/channels/daemon reload|shutdown、401 用例、token 文件 0600）。续做第一步应是核对这份清单，缺什么补什么，然后按"一个任务一个 commit"把它作为 T25 落到 `main`：

```bash
git checkout main && git merge --ff-only wip/phase5-t25   # 或 cherry-pick 3c7fd4d
```

## 未开工（T26–T37）

- **T26** pidfile / 日志（redact 密钥）与轮转 / SIGTERM 优雅退出 + **把轮询调度接上**：定时器按配置间隔调 `runOnce`，且**必须用 `MarketCalendar.isMarketOpen` 把关（非交易时段不拉行情、不判定）**。目前 `isMarketOpen` 定义了但**没有任何调用方**，这是明确缺口（`core` 的 engine 有 `stale-quote` 兜底，但非交易时段会白拉行情）。
- **T27** 行情源错误退避（有上限）+ 连续失败达阈值发一条告警（走 `dispatchNotification`，发完重置计数），失败事件本身也进 `events`。
- **Phase 6 — CLI（T28–T34，7 个）**：`T28` commander 骨架 + `daemon status`（不可达退出码 3）；`T29` `daemon start|stop|restart|logs`（含 stale pidfile 清理）；`T30` `add`/`rm`/`alerts`（level>0、direction 必填、repeat 枚举）；`T31` `ls` 表格 + `--json` + `NO_COLOR`；`T32` `watch` 前台刷新；`T33` `events` / `channels [test]` / `source test` / `config get|set`；`T34` `--autostart` 与提示文案。**这一阶段做完才有能手敲的命令。**
- **Phase 7 — 集成与文档（T35–T37，3 个）**：`T35` e2e（真 daemon + FakeSource + ConsoleNotifier，add→触发→通知）；`T36` `docs/architecture.md`、`docs/cli-reference.md`、`docs/config-reference.md`、README 快速上手；`T37` 真实验收（需要下面"待用户提供"的东西）。
- **Phase 8** 计划里明确本期不做（SMS/电话渠道、`sa ui` 本地页面、多源比对、launchd 自启、条件组合等），接口已留好。

## 续做方法（沿用已验证的工作方式）

1. 用 Codex 写代码，**前台**调用，`timeout` 给 400–420s：`cd ~/Documents/code/stock/stock-alert && codex exec '<只做一个 Task 的指令>' < /dev/null`，续跑用 `codex exec resume --last '<只做这一个 Task>'`。
2. **绝不要用后台执行**：本机后台任务无网络出站，codex 会静默挂死（不报错、不落日志）。
3. 超时被掐断是常态（模型走第三方中转）：先 `git status --short` 看残留，再 resume 只收尾当前 Task，**不要跳步**。
4. 每个 Task 完成后自己跑 `pnpm -r exec tsc --noEmit` + `pnpm test`，核对 `git log --oneline`，一个 Task 一个 commit（规则见 `AGENTS.md`）。
5. 适配器类改动（`sources`/`notifiers`）除了单测，必须用真凭据走一次真网冒烟（临时用例，跑完删除、不进 git）；**桩测试全绿不代表字段名写对**。

## 已知坑（都已踩过并修掉，别回退）

- `daily` 必须带日期范围并按 `trade_date` 取**最新**一行：不带范围时接口返回全历史，逐行覆盖写会把最老的一行（茅台 2001 年的 35.84）当现价。
- `rt_min` 真实字段是 `ts_code,freq,time,open,close,high,low,vol,amount`（**没有** `price`/`pre_close`），`time` 形如 `2026-09-30 15:00:00`（带横线）。
- 所有 `defaultHttpClient` 都要带 `AbortSignal.timeout`（`REQUEST_TIMEOUT_MS = 10_000`）：裸 `fetch` 在连接挂死时会永久卡住轮询循环。
- Discord webhook URL 白名单：`discord.com`/`discordapp.com` 及其子域 + 路径须含 `/api/webhooks/`（只认 `discord.com` 会误拒 `canary.`/`ptb.`）。
- 包边界用 `package.json` 的 `exports`（`@stock-alert/core`、`@stock-alert/core/storage`），**不要用 tsconfig `paths` 指到别的包的 `src`**，也不要在消费包里复制 `core` 已有的工具函数。

## 待用户提供 / 待决

- **Discord 凭据**：webhook URL（`DISCORD_WEBHOOK_URL`）或 bot token + channel id（`DISCORD_BOT_TOKEN` / `DISCORD_CHANNEL_ID`）。没有它 T37 的真实推送验收做不了，只能验到 `console` 渠道。凭据只放 `~/.stock-alert/.env`（已在 `.gitignore`），不进 git、不进日志。
- **轮询间隔**：计划默认 10s。tushare 免费额度下 10s 偏紧（实时价走新浪，tushare 只用于基础数据/日历/日线，故影响有限）。要不要改成 30s，等你定。
