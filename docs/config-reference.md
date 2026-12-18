# 配置参考

## 数据目录 `~/.stock-alert/`

| 路径 | 内容 |
| --- | --- |
| `.env` | 密钥（权限 0600，由 daemon 启动时读取，已存在的环境变量优先） |
| `config.json` | 用户级配置（可选） |
| `stock-alert.db` | SQLite：提醒、自选、提醒状态、最新行情、事件、投递记录、运行时设置 |
| `daemon.pid` / `daemon.token` | 进程号；控制面 bearer token（权限 0600，首次启动自动生成） |
| `logs/daemon.log` | 运行日志，按天轮转保留 7 天，密钥一律脱敏 |

## 配置项

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `pollIntervalSec` | `30` | 交易时段的检查间隔（秒，正整数）。运行时可用 `stockalert config set` 或仪表盘下拉框修改 |
| `host` | `127.0.0.1` | 控制面监听地址，**只允许 `127.0.0.1`** |
| `port` | `8787` | 控制面端口 |
| `notifiers` | `[{"id":"console"}]` | 启用的通知渠道，见下 |
| `secrets.*` | 无 | 见环境变量 |

校验用 zod，出错时会指出具体字段。

## 优先级（高到低）

命令行 flag > 环境变量 > `./stock-alert.config.json`（项目级）> `~/.stock-alert/config.json`（用户级）。

**例外**：通过 `stockalert config set` 或仪表盘改过的检查间隔保存在数据库里，**优先于以上所有来源**，重启后依然生效（合法范围 5–3600 秒）。

## 环境变量

| 变量 | 对应配置 | 说明 |
| --- | --- | --- |
| `STOCKALERT_POLL_INTERVAL_SEC` | `pollIntervalSec` | |
| `STOCKALERT_HOST` / `STOCKALERT_PORT` | `host` / `port` | CLI 也读 `STOCKALERT_PORT`（其次读 `config.json` 的 `port`） |
| `STOCKALERT_API_TOKEN` | `secrets.apiToken` | 指定控制面 token，不设则用 `daemon.token` |
| `TUSHARE_TOKEN` | `secrets.tushareToken` | 校验代码和取名称；没有则退回新浪。交易日历也用它，没有时退化为"周一至周五" |
| `DISCORD_WEBHOOK_URL` | `secrets.discordWebhookUrl` | 必须是 `discord.com` 或 `discordapp.com` 的 `/api/webhooks/` 地址 |
| `DISCORD_BOT_TOKEN` / `DISCORD_CHANNEL_ID` | `secrets.discordBotToken` / `discordChannelId` | bot 方式；`DISCORD_CHANNEL_ID` 为纯数字 |
| `FEISHU_WEBHOOK_URL` | `secrets.feishuWebhookUrl` | 飞书自定义机器人地址，必须是 `https://open.feishu.cn`（或 `open.larksuite.com`）的 `/open-apis/bot/v2/hook/` 地址 |
| `FEISHU_SECRET` | `secrets.feishuSecret` | 机器人开了"签名校验"时填它给的密钥；没开就不用填 |

## 通知渠道

| id | 何时启用 | 说明 |
| --- | --- | --- |
| `console` | 默认 | 输出到 daemon 的标准输出 |
| `mac` | macOS 上自动启用 | 系统通知（经 `osascript`），告警带提示音。首次可能需要在 系统设置 → 通知 里允许"脚本编辑器" |
| `windows` | Windows 上自动启用 | 系统 Toast 通知（经 Windows PowerShell 调 WinRT），告警带提示音、其他消息静音。通知来源显示为 Windows PowerShell；被关掉时在 设置 → 系统 → 通知 里打开 |
| `discord` | 配了 webhook 或 bot 凭据时自动启用 | 只配 bot token 时用 bot 方式，否则用 webhook；也可在 `notifiers` 里写 `{"id":"discord","transport":"bot"}` 指定 |
| `feishu` | 配了 `FEISHU_WEBHOOK_URL` 时自动启用 | 发一张消息卡片：标题是名称，正文是那句话；上涨红、下跌绿、其他蓝。机器人的安全设置推荐用"签名校验"；用"自定义关键词"时关键词要能命中正文（例如"价位"） |

系统通知渠道按 daemon 所在的操作系统自动选择：macOS 用 `mac`，Windows 用 `windows`，其他系统没有系统通知渠道。

每条提醒可以用 `--channel` 指定渠道；不指定表示全部渠道。通知失败会按 1s、5s、30s 退避重试，结果记在投递记录里。

## 失败处理

- 行情请求失败：指数退避（以检查间隔为起点，上限 5 分钟）；连续失败 3 次向全部渠道发一条错误通知，发完重置计数。每次失败都写一条 `error` 事件和日志。
- 概念板块（BK 代码）走东方财富，和个股分开：东方财富失败只影响板块，个股和指数照常更新、照常判定，日志记一条 `board quotes unavailable`（恢复时记 `board quotes recovered`）。板块行情 15 秒内不重复请求；请求失败后先用 5 分钟内的最近行情顶上，并退避 30 秒、60 秒……最长 5 分钟再试，避免被限流后越刷越久。取不到行情的提醒本轮跳过，不会让整轮失败。
- 行情源返回权限错误：立即告警并**停止轮询**，避免刷屏。修复凭据后 `stockalert daemon restart`。
