# 进度与续做记录

> 更新：2026-10-07 23:10（CST）。真相以 `git log --oneline` + `docs/plans/2026-10-07-stock-alert-mvp.md` 为准。

## 状态

**MVP 已可用**（daemon + CLI + 网页仪表盘全链路通）。`pnpm test` 228 用例全绿，`tsc` 无错。文档已齐（README、`docs/` 下的命令行 / 配置 / 架构 / UI 规格）。

- T1–T27 全部完成。
- 计划外但必需的两步（已做）：控制面支持实时 provider；`app.ts` 把配置/存储/数据源/通知/调度/控制面装配成 daemon，`main.ts` 为 `stockalertd` 入口（tsup 打包，迁移 SQL 复制到 `dist/migrations`）。
- CLI 已有：`daemon status|start|stop|restart|logs`、`add`、`rm`、`alerts`、`ls`、`watch`、`events`、`channels [test]`、`--no-autostart`、`--json`、`NO_COLOR`（对应 T28–T32、T34，以及 T33 的 events/channels）。
- **Web 仪表盘** `stockalert ui`（计划外新增，用户要求）：`packages/cli/ui/`（纯 HTML/CSS/JS，无新依赖）+ `src/ui-server.ts`（静态服务 + 注入 token 的 `/api/*` 代理，校验 Host/Origin，只放行 health/status/quotes/watchlist/alerts/events/channels）。页面：盯盘（价位标尺）/提醒/事件/渠道 + 添加提醒对话框，支持深色、手机宽度。`model.js` 是页面与测试共用的纯逻辑。
- 默认轮询间隔已改为 **30s**。
- 新浪行情已真网冒烟通过（`600519.SH`/`000001.SZ`，GBK 名称、昨收、时间戳均正确）。

## 还没做

- **T35 进程级 e2e**：`packages/daemon/test/app.test.ts` 已在进程内用真实控制面 + FakeSource + ConsoleNotifier 走完"添加提醒 → 穿越 → 通知 → 事件"，如需真进程级用例要先让 daemon 入口支持注入假行情源。
- **T37 真实验收**：Discord 推送、mac 通知、真实穿越触发都已在真实环境跑通过一次（2026-10-08 `600127` 上穿 14.08）；还没做的是一个完整的"交易日全天"观察。
- 分支 `wip/phase5-t25` 内容早已并入 main，可删。

## 使用

```bash
pnpm install && pnpm -r build
node packages/cli/dist/main.js add 600519 --at 1500 --direction up   # 自动拉起 daemon
node packages/cli/dist/main.js ls
node packages/cli/dist/main.js ui          # 打开 Web 仪表盘 http://127.0.0.1:19480
# 想直接敲 stockalert：运行 ./scripts/install.sh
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

## 2026-12-08 ETF / 指数 / 大盘概览

- `normalizeCode` 补了 ETF 前缀（`5` → SH，`1` → SZ），`classifySymbol` 区分 stock / etf / index，`INDEX_SYMBOLS` 是内置指数表。
- daemon 的 `verifyStock` / `lookupSymbol` 只对股票走 tushare `stock_basic` 的名单校验，ETF 和指数由行情源证明存在；`/quotes` 每行带 `kind`。
- 新增 `GET /overview`（`packages/daemon/src/overview.ts`）：指数快照 + 全市场涨跌家数与涨跌停数。涨跌家数用 tushare 名单 + Sina 全市场批量行情自己数（Sina 单请求可拿 800 个代码），30 秒缓存、休市不重扫；指数 3 秒缓存，失败时返回上一次的值。
- 仪表盘新增大盘条，盯盘拆成"个股"（含 ETF）和"指数"两个 tab，添加对话框可选标的类型。

## 2026-12-08 概念板块（PCB / CPO 等）

- `isBoardCode` 认 `BK\d{4}`，归一化原样保留，`classifySymbol` 归到 index，因此板块和指数共用一块盯盘面板与同一套穿越逻辑。
- 新增 `EastmoneyBoardSource`（`packages/sources/src/eastmoney.ts`）：`ulist.np` 取板块行情（f2 现价 / f18 昨收），`clist` 分页取约 570 个概念板块做搜索；板块目录落盘到 `~/.stock-alert/boards.json`（API 限流很凶，冷启动失败时用旧目录），请求有 12 秒截止，主机轮换重试。
- daemon 把 `BK*` 路由到板块源、其余走原来的 Sina/tushare；新增 `GET /boards?q=` 给仪表盘做搜索。
- 添加对话框的指数模式加了搜索框，交易所指数与概念板块分组显示。

## 2026-12-08 分时预览

- 数据：个股/ETF/指数取新浪 5 分钟 K 线（`CN_MarketData.getKLineData`，一天一次够用），概念板块取东财 `trends2` 1 分钟；`IntradayService`（`packages/daemon/src/intraday.ts`）按 60 秒缓存，并把最新报价作为当前分钟的样本追加进去，曲线末端永远等于现价。
- 接口：`GET /intraday?codes=a,b,c`，返回每只标的的 `prevClose` 与当天点位；失败时返回上一次的序列。
- 前端：`sparkGeometry` 纯函数把点位映射到压缩后的交易时段横轴（午休不占宽度），昨收虚线、渐变填充、末端圆点；点数不足 2 个时画灰色虚线占位。
