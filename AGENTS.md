# AGENTS.md — stock-alert

> Notes for AI coding agents working in this repository (written in Chinese). Human contributors can read `README.md` and the docs under `docs/` instead; the rules below still describe how changes are expected to be made.

## 交互约定
- 和我交互用中文；代码、变量名、commit message、注释用英文。

## 这个仓库是什么
`stock-alert`：TypeScript 命令行股票监控器。后台 daemon 轮询行情，价格穿越用户指定的核心价位时通过可插拔通知渠道（先 Discord）告警。
**实现计划在 `docs/plans/2026-10-07-stock-alert-mvp.md`，按其中的 Task 编号顺序执行，一次只做一个 Task。**

## 硬性规则
1. **TDD**：每个 Task 先写失败的测试 → 运行确认失败 → 写最小实现 → 运行确认通过 → commit。不允许先写实现再补测试。
2. **一个 Task 一个 commit**，conventional commits（`feat:` / `test:` / `chore:` / `docs:`）。
3. **不要做计划外的功能**，不要引入计划里没写的依赖。缺库先问，不要自己挑。
4. **`packages/core` 不得依赖任何具体适配器**（sources / notifiers / daemon / cli）。依赖方向只允许 `daemon → core|sources|notifiers`、`cli → core`、`sources|notifiers → core`。
5. **密钥只从环境变量或 `~/.stock-alert/.env` 读**，绝不写进代码、测试、日志或 commit。日志里一律 redact。
6. 测试不得访问真实网络：HTTP 全部打桩（msw/nock），时间全部注入（不要用真实 `Date.now()` 直接判定业务逻辑）。

## 技术栈与命令
- Node 22+（本机 v23.9.0）、pnpm workspaces、TypeScript ESM（NodeNext, strict）、vitest、tsup、commander、better-sqlite3、zod
- `pnpm install` — 装依赖
- `pnpm -r exec tsc --noEmit` — 类型检查（必须无错）
- `pnpm test` — 跑测试（必须全绿）
- `pnpm -r build` — 构建

## 包结构
```
packages/core        领域模型 + 端口 + 穿越状态机 + SQLite 存储（无网络、无进程副作用）
packages/sources     MarketDataSource 适配器：tushare / sina / fake
packages/notifiers   Notifier 适配器：console / discord（webhook|bot），预留 sms/phone
packages/daemon      stockalertd：配置、轮询、调度、控制面 HTTP、pidfile、日志
packages/cli         stockalert：命令行客户端
```
