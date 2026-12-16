# Stock Alert

[![ci](https://github.com/sysean/stock-alert/actions/workflows/ci.yml/badge.svg)](https://github.com/sysean/stock-alert/actions/workflows/ci.yml)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

A 股价位提醒工具：后台服务在交易时段轮询行情，价格**穿越**你设的价位时，直接用 **macOS 系统通知**提醒你——一句话推到通知中心，例如「金健米业：上涨到 14.08 价位，请注意」。Windows 上则是系统 Toast 通知。飞书、Discord 和控制台是附加选项。

支持个股、ETF 和指数。提供两种用法：命令行 `stockalert`，以及本地网页仪表盘（`stockalert ui`）。

**English docs: [README.md](README.md)**

![仪表盘：个股盯盘与大盘条](docs/images/dashboard-stocks.png)

## 特点

- **只认穿越**：价格越过价位的那一笔才提醒。现价已经在价位上方时，`↑` 规则会一直沉默，要等价格回落再穿上去才响。
- **三种重复策略**：`once`（响一次就退休）、`rearm`（价格回撤后可以再响）、`every`（每次穿越都响，带冷却）。
- **个股、ETF、指数都能盯**：`600519`、`512800`、`000001.SH` 都行，各自的代码校验走各自的来源。
- **分时预览**：每行一条当天走势小图——个股、ETF、交易所指数用 5 分钟 K 线，概念板块用 1 分钟数据；昨收是虚线基准，最新价是末端圆点。曲线的最后一截由轮询补上，所以你看到的线一直画到当前价。
- **仪表盘带大盘条**：七大指数 + 全市场涨跌家数 + 涨停/跌停家数压在一行 30px 里；个股和指数分成两块互不干扰。
- **涨跌停感知**：每个价位都标着「今日可触达 / 今日无法触达」，按板块规则（10% / 20% / 30%，主板 ST 5%）估算，`--at 1500` 这种笔误当场就能看出来。
- **系统原生通知**：daemon 自动识别操作系统，挂上对应的系统通知渠道，不用装任何配套 app——macOS 走通知中心，Windows 走 Toast。标题是股票或指数名字，正文就是那一句话。控制台始终有，飞书和 Discord 可选。
- **故障告警**：行情连续失败 3 次发一条告警；凭据报权限错误立刻告警并停止轮询。

## 截图

| 命令行 | 仪表盘：指数盯盘 |
| --- | --- |
| ![stockalert ls](docs/images/cli-ls.png) | ![指数盯盘](docs/images/dashboard-indexes.png) |

## 通知

### macOS（日常真正会感知到的那个）

macOS 上 daemon 会自动注册一个叫 `mac` 的原生通知渠道——不用装配套客户端、不用 OAuth、不用 bot。价位被穿越时，系统通过通知中心推一条：

- **标题**是股票或指数名字（`四川长虹`、`上证指数`），**正文**是那一句话（`上涨到 9.03 价位，请注意`，设了备注会带上）；
- 告警级消息带 **Glass** 提示音，测试和跳过类消息不响；
- 它是一条真正的通知中心记录，开会时触发的价位，开完会在通知中心等着你。

![macOS 系统通知](docs/images/macos-notifications.png)

通知的发送方显示为 `Script Editor`，因为这些通知是通过 `osascript` 投递的——真正告诉你「哪只标的触发了」的是标题。消息文本以 `argv` 传入，不会被拼进 AppleScript，所以中文名、备注里的引号都不会破坏脚本。如果 macOS 把通知权限关了，用 `stockalert channels test mac` 能立刻确认：发送会报失败，而不是悄悄吞掉。

零配置也能用：连 `~/.stock-alert/.env` 都没有时，你依然有控制台输出加这些系统通知。

### Windows

在 Windows 上同样是自动的，渠道叫 `windows`：daemon 发现自己跑在 Windows 上，就通过 Windows PowerShell（Windows 10/11 自带，不用装）弹系统 Toast 通知。标题、正文和 macOS 一样；告警带默认提示音，其他消息静音。通知来源显示为 Windows PowerShell。消息文本经环境变量传给 PowerShell，并作为纯文本节点插入，不会被当成脚本或 Toast XML 解析。用 `stockalert channels test windows` 可以确认能否弹出。

### 飞书（可选）

想把提醒发到飞书群，就在群里添加一个**自定义机器人**，把它的 webhook 地址写进 `~/.stock-alert/.env` 的 `FEISHU_WEBHOOK_URL`；如果机器人开了"签名校验"，再把密钥写进 `FEISHU_SECRET`。`feishu` 渠道会自动出现，发一张消息卡片：标题是名称（上涨红、下跌绿），正文是那句话。如果安全设置用的是"自定义关键词"，选一个消息里一定有的词，例如 `价位`。

### Discord（可选）

想把提醒发到手机或群里，就把 `DISCORD_WEBHOOK_URL`（或 `DISCORD_BOT_TOKEN` + `DISCORD_CHANNEL_ID`）写进 `~/.stock-alert/.env`，这个渠道就会和 `console`、系统通知渠道并列出现。单条提醒可以用 `--channel mac` 或 `--channel discord` 限定渠道。

## 安装

### 前置条件

- **Node 22 或更高版本**（`node -v` 查看）
- **pnpm**（没有的话：`npm install -g pnpm`）
- macOS 和 Windows 上会自动启用系统通知；Linux 上也能用，只是没有系统通知渠道

### 一键安装

在项目目录里运行：

```sh
./scripts/install.sh
```

脚本会依次：检查 Node 和 pnpm 版本 → 安装依赖 → 构建 → 把 `stockalert` 命令链接到全局目录（优先用 `npm prefix -g` 下的 `bin`，写不进去就用 `~/.local/bin`）。

装完验证：

```sh
stockalert --help
```

### 安装后的常见问题

| 现象 | 处理 |
| --- | --- |
| `command not found: stockalert` | 全局目录不在 PATH 里。脚本结束时会提示要加的那一行 `export PATH=...`，写进 `~/.zshrc` 后重开终端 |
| 用 nvm 切换了 Node 版本后命令没了 | 命令装在「当前 Node 版本」的全局目录里，切换版本后在项目目录重新运行 `./scripts/install.sh` |
| 想用 `sa` 这样的短命令 | 没有提供：macOS 自带 `/usr/sbin/sa`（进程记账工具），会冲突。可以自己加 `alias sal=stockalert` |

### 更新

```sh
git pull
./scripts/install.sh
stockalert daemon restart      # 让后台服务用上新代码
```

### 卸载

```sh
stockalert daemon stop
rm "$(which stockalert)"
rm -rf ~/.stock-alert          # 可选：删除你的提醒、日志和密钥
```

## 第一次使用

### 1. 配置密钥（可选，但建议）

没有任何配置也能跑：行情用新浪，通知只有控制台和系统通知（macOS / Windows）。要接飞书、Discord，或者用 tushare 校验股票代码，把凭据写进 `~/.stock-alert/.env`（**不要提交到 git**）：

```sh
mkdir -p ~/.stock-alert && chmod 700 ~/.stock-alert
cat > ~/.stock-alert/.env <<'ENV'
TUSHARE_TOKEN=你的 tushare token
DISCORD_WEBHOOK_URL=https://discord.com/api/webhooks/...
FEISHU_WEBHOOK_URL=https://open.feishu.cn/open-apis/bot/v2/hook/...
ENV
chmod 600 ~/.stock-alert/.env
```

| 变量 | 作用 |
| --- | --- |
| `TUSHARE_TOKEN` | 添加提醒时校验代码是否存在、取股票名称；没有则退回新浪 |
| `DISCORD_WEBHOOK_URL` | 用 Discord webhook 发通知 |
| `DISCORD_BOT_TOKEN` + `DISCORD_CHANNEL_ID` | 或者用 Discord bot 发通知（channel id 是纯数字） |
| `FEISHU_WEBHOOK_URL` | 用飞书自定义机器人发通知 |
| `FEISHU_SECRET` | 机器人开了"签名校验"时的密钥 |

改完运行 `stockalert daemon restart`。完整配置见[配置参考](docs/config-reference.md)。

### 2. 添加第一个提醒

```sh
stockalert add 600519 --at 1500 --direction up
```

意思是：贵州茅台价格**向上穿越** 1500 时提醒我。第一次运行会自动在后台启动服务，并提示「已启动后台服务」。添加时会校验代码是否存在，不存在会直接报错。

### 3. 看一眼、验证通知

```sh
stockalert ls                       # 盯着的标的、现价、离价位多远
stockalert channels                 # 有哪些通知渠道
stockalert channels test discord    # 往 Discord 发一条测试消息
stockalert ui                       # 打开网页仪表盘
```

## 日常使用

### 命令行

| 做什么 | 命令 |
| --- | --- |
| 加提醒（向上 / 向下穿越） | `stockalert add 600519 --at 1500 --direction up`<br>`stockalert add 000001 --at 11 --direction down` |
| ETF 提醒 | `stockalert add 512800 --at 0.90 --direction up`（5 开头是沪市 ETF，15/16/18 开头是深市基金） |
| 指数提醒 | `stockalert add 000001.SH --at 3700 --direction up`（指数必须带后缀，`000001.SH` 是上证指数） |
| 触发后继续提醒 | `--repeat rearm`（价格回落后再提醒）、`--repeat every`（每次穿越都提醒） |
| 只发到某个渠道 | `--channel discord`（不指定则发到全部渠道） |
| 看盯盘列表 | `stockalert ls`（`stockalert watch` 是不断刷新的版本） |
| 看所有提醒及状态 | `stockalert alerts` |
| 删提醒 | `stockalert rm 600519 --at 1500`（只删这个价位）<br>`stockalert rm 600519`（删这只股票的全部提醒） |
| 看触发历史 | `stockalert events` |
| 改检查间隔 | `stockalert config set pollIntervalSec 20`（5–3600 秒，立即生效） |
| 后台服务 | `stockalert daemon status \| start \| stop \| restart \| logs` |

任何命令后面加 `-h` 看用法，例如 `stockalert add -h`。所有命令说明见[命令行参考](docs/cli-reference.md)。

### 网页仪表盘

```sh
stockalert ui          # 默认 http://127.0.0.1:19480，自动打开浏览器，Ctrl-C 停止
stockalert ui          # 再运行一次（仪表盘已开着）：不报错，直接打开浏览器
```

- **大盘条**：页面顶部常显上证、深证成指、创业板指、沪深300、科创50、上证50、中证500，以及全市场上涨 / 下跌 / 平盘家数和涨停 / 跌停家数。整条只有 30px 高；指数区窄屏时横向滚动，涨跌家数固定钉在右侧。涨跌家数是全市场扫描，缓存 30 秒，休市保留最近一次结果。
- **个股**：股票和 ETF 一行一只，带「分时」迷你走势图和价位标尺，能直接看到现价离哪个价位最近、偏差多少；「接近触发」（离价位 1% 以内）会标出来；每个价位还标着「今日可触达 / 今日无法触达」（按昨收 ±10% / 20% / 30% 估算涨跌停），全部价位都碰不到的股票排在最后。
- **指数**：指数提醒单独一屏，和个股互不混淆；指数没有涨跌停限制，所以不显示可触达标记。选择框里同时列出概念板块（输入 `PCB`、`CPO` 直接筛），所以 PCB、CPO 这类题材可以像指数一样盯着、一样设提醒。
- **提醒、事件、渠道、日志**：增删提醒、启停开关、看触发和出错历史、发测试消息、查看后台日志。
- 顶部的「检查间隔」下拉框可以选 5 到 60 秒。
- 快捷键：`N` 添加、`/` 搜索、`1`–`6` 切换页面、`R` 刷新。
- 顶部状态栏有一个 GitHub 链接，指回本项目仓库。
- 「添加提醒」对话框里先选标的类型：**个股 / ETF** 输入代码，**指数** 从下拉列表里挑。

### 能盯什么

| 类型 | 格式 | 例子 |
| --- | --- | --- |
| 个股 | 6 位数字，可带后缀 | `600519`、`000001.SZ`、`300750`、`430047.BJ` |
| ETF / LOF | 6 位数字（看前缀定交易所） | `512800` → `512800.SH`、`159915` → `159915.SZ`、`161725` → `161725.SZ` |
| 指数 | 必须带后缀 | `000001.SH` 上证指数、`399001.SZ` 深证成指、`399006.SZ` 创业板指、`000300.SH` 沪深300、`000688.SH` 科创50、`000016.SH` 上证50、`000905.SH` 中证500 |
| 概念板块 | `BK` + 四位数字 | `BK0877` PCB、`BK1128` CPO概念——东方财富约 570 个板块都能用 |

### 它什么时候检查

- 只在 **A 股交易时段**（交易日 09:15–11:30、13:00–15:00）按检查间隔取行情；休市时每 60 秒做一次轻量检查，不取行情。
- 触发条件是价格**穿越**价位，不是单纯「高于/低于」。添加时如果现价已经在价位的「错误一侧」，页面会提示你。
- 行情请求连续失败 3 次会向你发一条告警；行情源报告没有权限时会立刻告警并停止轮询。

## 数据存在哪

全部在 `~/.stock-alert/`：提醒和状态（`stock-alert.db`）、日志（`logs/`）、密钥（`.env`）、控制面 token（`daemon.token`）。价格只缓存每只标的的最新一条，没有历史行情。详见[配置参考](docs/config-reference.md)和[架构](docs/architecture.md)。

## 文档

- [命令行参考](docs/cli-reference.md)
- [配置参考](docs/config-reference.md)
- [架构](docs/architecture.md)
- [仪表盘设计规格](docs/ui-design-spec.md)
- [实现计划](docs/plans/2026-10-07-stock-alert-mvp.md) 与 [进度](docs/PROGRESS.md)
- [English README](README.md)

## 开发

```sh
pnpm install
pnpm test                      # 全部测试，必须全绿
pnpm -r exec tsc --noEmit      # 类型检查
pnpm -r build                  # 构建 daemon 和 cli
```

规则见 [AGENTS.md](AGENTS.md)：TDD、一个任务一个 commit、测试不访问真实网络、`packages/core` 不依赖任何适配器。
