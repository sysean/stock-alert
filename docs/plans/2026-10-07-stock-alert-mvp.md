# Stock Alert — 实现计划（v1，MVP）

> **临时位置**：`~/Documents/code` 的 TCC 权限恢复后，本文件移动到 `~/Documents/code/stock/stock-alert/docs/plans/2026-10-07-stock-alert-mvp.md`。
> **给 Codex 的说明**：按 Task 顺序执行，每个 Task 走 TDD（先写失败测试 → 跑 → 最小实现 → 跑通 → commit）。不要跳步，不要顺手加未列出的功能。

**Goal:** 一个 TypeScript 命令行股票监控器：`stockalert add` 登记股票 + 核心价位，后台 daemon 轮询行情，价格穿越价位时通过可插拔通知渠道（先 Discord）告警。

**Architecture:** daemon / CLI 分离，像 docker engine 与 docker cli：`stockalertd` 常驻进程持有定时器、行情源连接、SQLite 状态与通知分发；`stockalert` 是无状态客户端，通过本机 HTTP 控制面（127.0.0.1 + bearer token）读写 daemon 状态。领域逻辑（穿越判定、告警状态机）与外部依赖（行情源、通知渠道）之间用端口/适配器隔离，新增短信/电话只是新增一个 adapter + 注册表登记。

**Tech Stack:** Node 22+（本机 v23.9.0）、pnpm workspaces、TypeScript（ESM, strict）、vitest、tsup、commander（CLI）、better-sqlite3（状态）、zod（配置校验）、undici/native fetch（HTTP）。无 ORM、无前端框架。

---

## 0. 必须先确认的事（阻塞项）

- [ ] **macOS 权限**：Hermes/Codex 读不了 `~/Documents/code`（TCC 把请求记在 `/usr/bin/osascript` 名下，读目录直接挂死）。需要给 `/Applications/Hermes.app` 和 `/usr/bin/osascript` 开「完全磁盘访问」，然后重启 Hermes。
- [x] **tushare token**：已在本机（环境变量 `TUSHARE_TOKEN`，`~/.zshrc` 里也有一份）。实测可用：`stock_basic` / `trade_cal` / `daily` / `limit_list_d` / `rt_min`；不可用：`rt_k`（无权限）。daemon 侧从 `~/.stock-alert/.env` 或环境变量读取，**不进 git**。
- [x] **实时行情源已定**：tushare 的 `rt_k` 本账号无权限（`40203`），`rt_min` 虽可用但不作为实时价来源。**实时价格只用新浪免费源 `hq.sinajs.cn`**（已实测：单请求 20 只 351 ms 全量返回、连打 3 次无限流、GBK 需解码、带 `Referer`）。tushare 只负责基础信息 / 交易日历 / 日线。

## 1. 目录与包结构

仓库根：`~/Documents/code/stock/stock-alert`

```
stock-alert/
  package.json                # pnpm workspace root, scripts: build/test/lint/typecheck
  pnpm-workspace.yaml
  tsconfig.base.json
  AGENTS.md                   # 给 Codex 的仓库约定（中文交互、commit 规范、TDD 要求）
  .env.example                # TUSHARE_TOKEN=, DISCORD_WEBHOOK_URL=, STOCKALERT_API_TOKEN=
  .gitignore                  # node_modules, dist, .env, *.db, logs/
  docs/
    plans/2026-10-07-stock-alert-mvp.md   # 本文件
    architecture.md
    cli-reference.md
    config-reference.md
  packages/
    core/          # 领域 + 端口 + 状态机 + 存储（无 I/O 副作用）
    sources/       # MarketDataSource 适配器：tushare / sina / fake
    notifiers/     # Notifier 适配器：console / discord（webhook|bot），预留 sms/phone
    daemon/        # stockalertd：配置、轮询、调度、控制面 HTTP、pidfile、日志
    cli/           # stockalert：命令行
```

包间依赖只允许 `cli → core`、`cli → (自带 http client)`、`daemon → core|sources|notifiers`、`sources|notifiers → core`。`core` 不依赖任何具体适配器。

## 2. 领域模型与端口（`packages/core/src/ports.ts`）

```ts
export interface Quote {
  code: string;          // 统一格式：600519.SH / 000001.SZ / 430047.BJ
  name?: string;
  price: number;
  prevClose?: number;
  ts: string;            // ISO8601，行情时间（不是抓取时间）
  source: string;        // 'tushare' | 'sina' | 'fake'
}

export interface MarketDataSource {
  readonly id: string;
  /** 单只报价；失败抛 MarketDataError（含 retryable 标记） */
  getQuote(code: string): Promise<Quote>;
  /** 批量报价，实现内部要合并请求（tushare 支持多 code / 全市场快照） */
  getQuotes(codes: string[]): Promise<Quote[]>;
  /** 可选：代码搜索/校验（tushare 用 stock_basic 缓存） */
  search?(q: string): Promise<SymbolInfo[]>;
}

export type AlertDirection = 'up' | 'down';       // 用户明确指定穿越方向
export type AlertRepeat = 'once' | 'rearm' | 'every';

export interface Alert {
  id: string;
  code: string;
  level: number;                 // 核心价位
  direction: AlertDirection;      // 上穿 / 下穿
  repeat: AlertRepeat;            // 默认 rearm
  rearmPct: number;               // 默认 0.3（%）：价格反向离开 level 这么多后重新武装
  cooldownSec: number;            // 默认 900
  notifiers: string[];            // 渠道 id 列表；空 = 用全局默认渠道
  note?: string;
  enabled: boolean;
  createdAt: string;
}

export interface AlertNotification {
  title: string;
  body: string;
  severity: 'info' | 'alert';
  alertId: string;
  eventId: string;
  code: string;
  price: number;
  level: number;
  direction: AlertDirection;
  firedAt: string;
}

export interface Notifier {
  readonly id: string;                      // 'discord' | 'sms' | 'phone' | 'console'
  readonly kind: 'push' | 'sms' | 'voice';
  /** 发一条；失败抛 NotifyError（retryable 决定是否重试） */
  send(msg: AlertNotification): Promise<{ ok: true } | { ok: false; error: string; retryable: boolean }>;
  /** 启动时校验凭据/连通性 */
  healthcheck(): Promise<void>;
}
```

## 3. 穿越判定状态机（`packages/core/src/engine.ts`）

纯函数，无 IO，全部靠单测覆盖。

```ts
export type AlertStateName = 'armed' | 'fired' | 'disarmed' | 'expired';
export interface AlertState { name: AlertStateName; lastPrice?: number; lastFiredAt?: string; }

export function evaluateAlert(
  alert: Alert,
  state: AlertState,
  prev: Quote | undefined,
  curr: Quote,
  now: Date,
): { fire: boolean; reason?: string; next: AlertState };
```

规则：
- `direction='up'`：`prev.price < level && curr.price >= level` 触发；`'down'` 反之（若同一 tick 没有 prev，则用 `state.lastPrice` 做基准）。
- `repeat='once'`：触发后 `expired`，永不再报。
- `repeat='every'`：只要仍在穿越侧且距上次触发 ≥ `cooldownSec` 就重复报。
- `repeat='rearm'`（默认）：触发后进入 `disarmed`；当价格反向离开 level 超过 `rearmPct%` 后回到 `armed`。
- 停牌/无报价（price<=0 或 ts 未更新）不触发、不改变状态（防抖动），但在 events 里留一条 `skipped` 记录。

## 4. 存储（`packages/core/src/storage/`）

SQLite（`better-sqlite3`，WAL，`~/.stock-alert/state.db`），迁移用顺序编号的 `migrations/001_init.sql` + `user_version`。

- `symbols(code PK, name, exchange, updated_at)`
- `watchlist(code PK, added_at, note)`
- `alerts(id PK, code, level, direction, repeat, rearm_pct, cooldown_sec, note, enabled, created_at)`
- `alert_state(alert_id PK, state, last_price, last_fired_at, last_fired_price)`
- `quotes(code PK, price, prev_close, ts, source, fetched_at)` — 最新快照
- `events(id PK, alert_id, code, kind /* fired|skipped|error|test */, price, level, direction, ts, message)`
- `deliveries(event_id, channel, status /* pending|sent|failed */, attempts, error, sent_at)` — 每渠道独立重试账本
- `kv(key PK, value)` — 例如 `trade_cal:20261007`

仓储接口（`AlertRepository` / `QuoteCacheRepository` / `EventRepository` / `KvRepository`）定义在 core，实现在 core 内部（同一个包，便于 in-memory 测试：`newStorage(':memory:')`）。

## 5. 数据源适配器（`packages/sources/`）

统一契约测试（`packages/sources/test/contract.ts`）：每个 adapter 跑同一组用例（HTTP 用 msw/nock 打桩，绝不打真网）。

**角色划分（已按实测定稿）**

- `SinaSource`（**实时价主源**，无 token）：`GET https://hq.sinajs.cn/list=sh600519,sz000001`，必须带 `Referer: https://finance.sina.com.cn`；响应是 GBK 文本（`var hq_str_sh600519="名称,今开,昨收,现价,最高,最低,买一,卖一,成交量,成交额,...,日期,时间"`），要 `iconv`/`TextDecoder('gbk')` 解码。
  - 实测：单请求 20 只代码 351 ms 全量返回；连打 3 次 110–130 ms 无限流。单次可带数十至数百只（实现里按 50 只一批切分）。
  - **数据新鲜度**：响应末尾带行情日期与时间，非交易时段返回上一交易日收盘。`Quote.ts` 必须用这个时间而不是抓取时间，过期数据走"跳过不判定"。
- `TushareSource`（**基础数据 / 日历 / 日线**）：`POST https://api.tushare.pro`，body `{api_name, token, params, fields}`。
  - `stock_basic`（代码/名称/行业，缓存 24h）、`trade_cal`（交易日历，缓存当日）、`daily`（日线，用于昨收/历史校验）。
  - `rt_k` 本账号**无权限**（返回 `40203`），不要用；`rt_min` 可用但**默认不启用**，仅在配置里显式切换时才作为备用实时源。
  - 错误码映射：`40203 没有接口访问权限` → `MarketDataError{retryable:false, reason:'permission'}`；`40203 频率超限` → `retryable:true`。
- `FakeSource`：测试与开发用，价格由测试脚本喂入。
- 代码格式：内部统一 `600519.SH`；`normalizeCode('600519') → '600519.SH'`（6/9 开头 = SH，0/3 开头 = SZ，4/8 开头 = BJ）；新浪用 `sh600519` 这种前缀格式，转换函数要单测。

## 6. 通知适配器（`packages/notifiers/`）

- `ConsoleNotifier`（id `console`）：本地日志/终端输出，永远是兜底渠道。
- `DiscordNotifier`（id `discord`）：支持两种 transport —— `webhook`（`DISCORD_WEBHOOK_URL`，最省事）与 `bot`（`DISCORD_BOT_TOKEN` + `DISCORD_CHANNEL_ID`，走 REST `POST /channels/{id}/messages`）。用 rich embed 展示：股票名(代码)、现价、触发的价位、方向、时间。
- `NotifierRegistry`：`{ [id]: (config) => Notifier }`，从配置构建；未知 id 直接报错（不静默丢弃）。
- 重试：可重试错误按 1s/5s/30s 退避 3 次，结果写 `deliveries`。
- 预留 `SmsNotifier` / `VoiceNotifier`：只留接口与占位实现（`NotImplementedNotifier`），Phase 8 实现。

## 7. daemon（`packages/daemon/`）

- 配置来源优先级：CLI flag > 环境变量 > `./stock-alert.config.json`（项目级）> `~/.stock-alert/config.json`。zod 校验，报错要指出具体字段。
- 轮询：默认 `pollIntervalSec: 30`；只在 A 股交易时段轮询（09:15–11:30、13:00–15:00，周一至周五，交易日历由 tushare `trade_cal` 缓存，拿不到就退化为"工作日+本地节假日表"），非交易时段降到 60s 做一次轻量检查。
- 单轮流程：批量 `getQuotes(watchlist)` → 写快照 → 对每个 enabled alert 调 `evaluateAlert` → 触发的写 `events` → 分发通知 → 写 `deliveries`。
- 失败处理：源错误指数退避（上限 5 分钟），连续失败 3 次发一条 `error` 事件到默认渠道（自诊断）；凭据错误（401/权限）立刻告警并停止轮询，避免刷屏。
- 控制面：HTTP `127.0.0.1:8787`（配置可改），所有请求要 `Authorization: Bearer <token>`，token 由 daemon 首次启动生成并写 `~/.stock-alert/daemon.token`（0600）。
  - `GET /health`、`GET /status`、`GET /quotes`、`GET /watchlist`、`POST /watchlist`、`DELETE /watchlist/:code`
  - `GET|POST /alerts`、`PATCH|DELETE /alerts/:id`、`POST /alerts/:id/test`
  - `GET /events?limit=`、`GET /channels`、`POST /channels/:id/test`
  - `POST /daemon/reload`、`POST /daemon/shutdown`
- 进程：pidfile `~/.stock-alert/daemon.pid`；日志 `~/.stock-alert/logs/daemon.log`（按天轮转，保留 7 天）；SIGTERM/SIGINT 优雅退出（停定时器、关 DB、删 pidfile）。日志中 token/webhook 一律 redact。

## 8. CLI（`packages/cli/`，bin: `stockalert`，别名 `sa`）

用法参考 skillshare 的手感（子命令扁平、`list` 默认给人看、`--json` 给机器看）：

```
sa daemon start|stop|restart|status|logs [-f]
sa add 600519 --at 1500 --direction up [--repeat rearm] [--rearm 0.3] [--channel discord] [--note "破前高"]
sa ls                                  # 表：代码 名称 现价 涨跌% 已挂价位 下次触发方向
sa watch [--interval 3]                # 前台刷新视图（同一份数据，纯展示）
sa alerts [--code 600519]              # 列出规则与其状态（armed/fired/disarmed）
sa rm 600519 [--at 1500]               # 删股票或删某条规则
sa events [--limit 20]                 # 告警历史
sa channels [test <id>]                # 渠道列表 / 发测试消息
sa source test 600519                  # 单独验数据源
sa config get|set <key> [value]
sa ui                                  # Phase 8：本地页面
```

- 默认 `--autostart`：daemon 没跑时 `add`/`ls`/`watch` 自动拉起，并提示"已启动后台服务 (pid=NNN)"；`--no-autostart` 关闭。
- 输出：默认彩色表格（不依赖第三方 UI 库，手写对齐，尊重 `NO_COLOR`）；`--json` 输出稳定 schema 便于脚本化。
- 退出码约定：0 成功、1 一般错误、2 用法错误、3 daemon 不可达。

## 9. 测试策略

- 单元：`engine`（表格驱动覆盖 4 种 repeat × 上下穿 × 抖动/停牌）、`storage`（`:memory:`）、配置校验、代码归一化。
- 契约：每个 source/notifier adapter 跑同一组用例，HTTP 全部打桩。
- 集成：起一个真的 daemon（临时端口 + FakeSource + ConsoleNotifier），通过 HTTP 控制面走完"add → 价格穿越 → 收到通知"全链路（`packages/daemon/test/e2e.test.ts`）。
- 手动验收（真实网络）：`sa source test 600519`、`sa channels test discord`、`sa add ... --at <当前价上方一点> --direction up` 然后盯着看它触发一次。

---

## Task 列表（每个 2–5 分钟粒度，TDD，逐条 commit）

### Phase 0 — 骨架
- **T1** `pnpm init` + workspace（core/sources/notifiers/daemon/cli 五个包）+ `tsconfig.base.json`（strict, ESM, NodeNext）+ 各包 `package.json`/`tsconfig.json`。
  验收：`pnpm -r exec tsc --noEmit` 通过。
- **T2** vitest 接入（root `vitest.workspace.ts`）+ 一个 `core` 里的占位测试跑通。
  验收：`pnpm test` 输出 1 passed。
- **T3** `.gitignore`/`.env.example`/`AGENTS.md`/`README.md` 骨架；`git init` + 首次 commit。

### Phase 1 — 领域与状态机
- **T4** ports.ts 类型 + `normalizeCode` + 单测（600519/000001/300750/688981/430047/8xxxxx.BJ）。
- **T5** `evaluateAlert` 上穿基础用例（armed → fired）——先写测试再实现。
- **T6** 下穿用例。
- **T7** `repeat='once'`、`repeat='every'`（含 cooldown）用例。
- **T8** `repeat='rearm'` 含 `rearmPct` 的用例。
- **T9** 抖动/无报价（price<=0、ts 未变）跳过用例。

### Phase 2 — 存储
- **T10** `openStorage(path)` + 迁移 001（建全部表）+ 迁移幂等测试。
- **T11** `AlertRepository` CRUD + `alert_state` 读写测试。
- **T12** `QuoteCacheRepository`（upsert 最新价）+ `EventRepository`（写事件/查最近 N 条）+ `DeliveriesRepository`。
- **T13** `KvRepository`（交易日历缓存）。

### Phase 3 — 数据源
- **T14** adapter 契约测试文件 + `FakeSource` 实现。
- **T15** `SinaSource`（**实时价主源**）：文本响应解析、GBK 解码、按 50 只切批、行情时间戳透传（非交易时段标 stale）；单测覆盖正常/停牌（全 0）/空响应/某只为空。
- **T16** `TushareSource`（基础数据/日历/日线）：`stock_basic` 缓存 24h、`trade_cal` 缓存当日、`daily`；`40203` 权限错误与频次错误分别映射 `MarketDataError`。
- **T17** 源注册表 + 角色路由：实时价固定走 `SinaSource`；基础数据/日历走 `TushareSource`。可选启用 `rt_min` 作为次级实时源（默认关闭，配置显式打开）。

### Phase 4 — 通知
- **T18** `NotifierRegistry` + `ConsoleNotifier` + 单测。
- **T19** `DiscordNotifier` webhook transport（embed 渲染 + 单测）。
- **T20** `DiscordNotifier` bot transport（REST，单测）。
- **T21** 重试与 `deliveries` 落账（可重试/不可重试分支用例）。

### Phase 5 — daemon
- **T22** 配置加载（zod schema + 四级优先级 + 字段级报错）测试。
- **T23** 市场时段判定 + 交易日历缓存（注入假时钟测试）。
- **T24** 轮询循环核心 `runOnce(deps, now)`（FakeSource + 内存库，断言事件与状态迁移）。
- **T25** 控制面 HTTP 服务器 + bearer 鉴权（401 用例）+ token 文件权限 0600。
- **T26** pidfile / 日志与轮转 / SIGTERM 优雅退出。
- **T27** 错误退避与"连续失败告警"逻辑。

### Phase 6 — CLI
- **T28** commander 骨架 + `daemon status`（daemon 不可达走退出码 3）。
- **T29** `daemon start|stop|restart|logs`（含 stale pidfile 清理）。
- **T30** `add` / `rm` / `alerts`（参数校验：level>0、direction 必填、repeat 枚举）。
- **T31** `ls` 表格输出 + `--json` + `NO_COLOR`。
- **T32** `watch` 前台刷新。
- **T33** `events` / `channels [test]` / `source test` / `config get|set`。
- **T34** `--autostart` 逻辑与提示文案。

### Phase 7 — 集成与文档
- **T35** e2e：真 daemon + FakeSource + ConsoleNotifier，走完 add→触发→通知。
- **T36** `docs/architecture.md`、`docs/cli-reference.md`、`docs/config-reference.md`、README 快速上手（3 条命令）。
- **T37** 手动真实验收（tushare token + Discord webhook）并记录结果。

### Phase 8 — 后续迭代（本期不做，但接口已留好）
- SMS（阿里云/Twilio）与电话（语音）Notifier；`sa ui` 本地页面（读控制面）；多数据源并行比对；告警历史统计（触发次数/命中率）；`launchd` 开机自启；条件组合（"同时满足均线"这类）；持仓成本与盈亏提醒。

## 风险与对策

| 风险 | 对策 |
|---|---|
| 新浪接口非官方，可能被限流/改格式 | 主源风险已知：单请求批量、超时+退避、解析失败单独告警；`sa source test` 可一键确认；必要时配置切到 `rt_min` 备用源 |
| 轮询被限频/封禁 | 批量请求优先（一次多 code）、间隔可配、失败指数退避 |
| 非交易时段的无效轮询 | 交易日历 + 时段判断，非交易时段降频 |
| 通知丢失 | `deliveries` 账本 + 3 次退避重试；失败事件本身也进 `events` |
| 密钥泄漏 | token 只从 env/`~/.stock-alert/.env` 读，日志 redact，`.env` 进 `.gitignore` |
| 抖动误报 | 穿越判定用"前一 tick 基准 + rearm 缓冲 + cooldown"，停牌/无更新直接跳过 |

## 待用户确认（不阻塞 Phase 0–2，可在 Phase 3 前答复）

1. 轮询间隔默认 10s 够吗？（tushare 免费额度下 10s 可能吃紧，可改 30s/60s）
2. 告警消息内容要什么字段？现在按"股票名(代码) 现价 / 触发价位 / 方向 / 时间"设计。
3. 需要"双向穿越都报"这一个方向值吗？（现在只有 up/down，必要时加 `either`）
4. Discord 走 webhook 还是走你现有的 Hermes bot token？
5. 要不要开机自启（launchd）？
