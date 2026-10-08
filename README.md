# Stock Alert

A 股价位提醒工具：后台 daemon 在交易时段轮询行情，价格穿越你设的价位时，通过 Discord、macOS 通知等渠道提醒你。带命令行（`sa`）和本地网页仪表盘（`sa ui`）。

## 快速上手

```sh
pnpm install
pnpm -r build
# 可选：之后直接敲 sa
(cd packages/cli && pnpm link --global)

sa add 600519 --at 1500 --direction up    # 第一次会自动在后台启动 daemon
sa ls                                      # 看盯着的股票、现价和离价位多远
sa ui                                      # 打开网页仪表盘（http://127.0.0.1:19480）
```

没有 `sa` 时，把 `sa` 换成 `node packages/cli/dist/main.js`。

## 配置通知和数据源

密钥只放在 `~/.stock-alert/.env`（权限 `0600`，不要提交）：

```sh
TUSHARE_TOKEN=...             # 用 tushare 校验股票代码、取名称（没有则退回新浪）
DISCORD_BOT_TOKEN=...         # 或者用 DISCORD_WEBHOOK_URL=...
DISCORD_CHANNEL_ID=...        # bot 方式需要，纯数字
```

改完运行 `sa daemon restart`，再用 `sa channels test discord` 验证。macOS 上会自动启用系统通知。

## 它怎么工作

- 价位只在 **A 股交易时段**（09:15–11:30、13:00–15:00，交易日）检查，休市时每 60 秒做一次轻量检查，不取行情。
- 行情来自新浪（实时），tushare 负责股票列表和交易日历。
- 页面会标出每个价位**今天能不能触达**（按昨收 ±10% 估算涨跌停），全部价位都碰不到的股票排在后面。
- 提醒触发条件是**价格穿越**价位，不是"高于/低于"。添加时如果现价已在价位的"错误一侧"，页面会提示。
- 触发后行为：`once` 只提醒一次；`rearm` 价格回落到阈值以下后再次提醒；`every` 每次穿越都提醒（带冷却）。

## 文档

- [命令行参考](docs/cli-reference.md)
- [配置参考](docs/config-reference.md)
- [架构](docs/architecture.md)
- [仪表盘设计规格](docs/ui-design-spec.md)
- [实现计划](docs/plans/2026-10-07-stock-alert-mvp.md) 与 [进度](docs/PROGRESS.md)

## 开发

```sh
pnpm install
pnpm test                      # 全部测试，必须全绿
pnpm -r exec tsc --noEmit      # 类型检查
pnpm -r build                  # 构建 daemon 和 cli
```

规则见 [AGENTS.md](AGENTS.md)：TDD、一个任务一个 commit、测试不访问真实网络、`packages/core` 不依赖任何适配器。
