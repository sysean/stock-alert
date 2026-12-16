# 架构

## 包与依赖方向

```
packages/core        领域模型、端口、穿越状态机、SQLite 存储（无网络、无进程副作用）
packages/sources     行情源适配器：新浪（实时）、tushare（股票列表/日历/日线）、fake
packages/notifiers   通知适配器：console、discord（webhook|bot）、feishu、mac、windows；重试与投递落账
packages/daemon      stockalertd：配置、轮询、调度、控制面 HTTP、日志、pidfile
packages/cli         stockalert：命令行客户端 + 本地仪表盘服务（ui/ 下是纯 HTML/CSS/JS）
```

允许的依赖：`daemon → core | sources | notifiers`，`cli → core`，`sources | notifiers → core`。**`core` 不依赖任何适配器。** CLI 不直接碰数据库和行情源，只通过控制面 HTTP 和 daemon 对话。

## 一轮轮询（`runOnce`）

1. 调度器（`PollScheduler`）用交易日历判断是否开市；休市只做轻量检查，**不取行情、不判定**。
2. 取全部启用提醒涉及的代码，批量请求行情，写入最新行情缓存。
3. 对每条提醒：**先同步确认它仍存在且启用**（避免你在轮询期间删除提醒造成外键错误），再用 `evaluateAlert(alert, state, 上一次行情, 当前行情, now)` 判定穿越，保存状态。
4. 触发的写一条 `fired` 事件，再向各渠道分发通知（失败退避重试），投递结果写入 `deliveries`。
5. 成功清零失败计数；失败交给 `FailureMonitor` 退避、记事件、必要时告警。

时间一律注入（`clock`），业务逻辑里不直接用 `Date.now()`，所以测试里不需要真实时间。

## 存储（SQLite，`better-sqlite3`，WAL）

| 表 | 内容 |
| --- | --- |
| `alerts` / `alert_state` | 提醒规则（你的配置）及其状态机状态 |
| `watchlist` | 自选股 |
| `quotes` | **每只股票只存最新一行**，每次轮询覆盖，没有价格历史。用途：判断穿越需要上一次价格；休市时仍能显示名称和最近收盘价；添加提醒时的预览 |
| `events` | `fired` / `error` 事件（测试通知发完即删，不留历史） |
| `deliveries` | 每个事件在每个渠道的投递结果，随事件级联删除 |
| `kv` | 交易日历缓存、运行时设置（检查间隔） |

迁移在 `packages/core/src/storage/migrations/`，打包时复制到 `dist/migrations`。

## 控制面（`127.0.0.1:8787`）

所有请求要 `Authorization: Bearer <token>`，token 在 `~/.stock-alert/daemon.token`（0600）。只绑定 `127.0.0.1`。

| 路由 | 说明 |
| --- | --- |
| `GET /health`、`GET /status`、`GET /quotes` | 存活、状态（含实时检查间隔）、最新行情 |
| `GET /watchlist`、`POST /watchlist`、`DELETE /watchlist/:code` | 自选 |
| `GET /alerts`（带 `state`）、`POST /alerts`、`PATCH /alerts/:id`、`DELETE /alerts/:id` | 提醒；创建时校验代码并缓存名称 |
| `POST /alerts/:id/test` | 按该提醒的参数发测试通知 |
| `GET /events?limit=`、`GET /logs?limit=&level=` | 事件历史、运行日志 |
| `GET /channels`、`POST /channels/:id/test` | 渠道及测试 |
| `GET /symbols/:code` | 查代码：名称、现价（tushare 优先，退回新浪） |
| `PATCH /settings` | 修改检查间隔（5–3600） |
| `POST /daemon/reload`、`POST /daemon/shutdown` | 重载配置（重建通知渠道）、优雅退出 |

## 仪表盘

`stockalert ui` 起一个本地服务（默认 `127.0.0.1:19480`）：提供静态页面，并把 `/api/*` 代理到控制面，**token 在服务端注入，浏览器拿不到**。代理校验 `Host`（防 DNS rebinding）、对写操作要求同源 `Origin`（防 CSRF），且只放行页面需要的路由，`/daemon/*` 不在其中。页面视觉规格见 [ui-design-spec.md](ui-design-spec.md)。

## 数据源分工

- **新浪**：实时价、昨收、名称（GBK 解码，需 `Referer`）。
- **tushare `stock_basic`**：股票是否存在及名称的权威来源（24 小时缓存）；`trade_cal` 交易日历（按日缓存）。不可用时退回新浪校验、退化为"周一至周五"。
- 所有 HTTP 客户端带 10 秒超时，避免连接挂死拖住轮询循环。

## 进程

- `daemon.pid` 防止重复启动；SIGTERM/SIGINT 优雅退出（停调度器、等待进行中的轮询、关库、删 pidfile）。
- 日志按天轮转，写入前脱敏 token、Bearer 头和 Discord / 飞书 webhook 地址。
