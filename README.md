# Stock Alert

A 股价位提醒工具。后台服务在交易时段轮询行情，价格**穿越**你设的价位时，通过 Discord、macOS 通知等渠道提醒你，消息只有一句话，例如"金健米业：上涨到 14.08 价位，请注意"。

提供两种用法：命令行 `stockalert`，以及本地网页仪表盘（`stockalert ui`）。

## 安装

### 前置条件

- **Node 22 或更高版本**（`node -v` 查看）
- **pnpm**（没有的话：`npm install -g pnpm`）
- macOS 上会自动启用系统通知；Linux 上也能用，只是没有系统通知渠道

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
| 用 nvm 切换了 Node 版本后命令没了 | 命令装在"当前 Node 版本"的全局目录里，切换版本后在项目目录重新运行 `./scripts/install.sh` |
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

没有任何配置也能跑：行情用新浪，通知只有控制台和 macOS 系统通知。要接 Discord、或者用 tushare 校验股票代码，把凭据写进 `~/.stock-alert/.env`（**不要提交到 git**）：

```sh
mkdir -p ~/.stock-alert && chmod 700 ~/.stock-alert
cat > ~/.stock-alert/.env <<'ENV'
TUSHARE_TOKEN=你的 tushare token
DISCORD_WEBHOOK_URL=https://discord.com/api/webhooks/...
ENV
chmod 600 ~/.stock-alert/.env
```

| 变量 | 作用 |
| --- | --- |
| `TUSHARE_TOKEN` | 添加提醒时校验代码是否存在、取股票名称；没有则退回新浪 |
| `DISCORD_WEBHOOK_URL` | 用 Discord webhook 发通知 |
| `DISCORD_BOT_TOKEN` + `DISCORD_CHANNEL_ID` | 或者用 Discord bot 发通知（channel id 是纯数字） |

改完运行 `stockalert daemon restart`。完整配置见[配置参考](docs/config-reference.md)。

### 2. 添加第一个提醒

```sh
stockalert add 600519 --at 1500 --direction up
```

意思是：贵州茅台价格**向上穿越** 1500 时提醒我。第一次运行会自动在后台启动服务，并提示"已启动后台服务"。添加时会校验代码是否存在，不存在会直接报错。

### 3. 看一眼、验证通知

```sh
stockalert ls                       # 盯着的股票、现价、离价位多远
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

- **大盘条**：页面顶部常显上证、深证成指、创业板指、沪深300、科创50、上证50、中证500，以及全市场上涨 / 下跌 / 平盘家数和涨停 / 跌停家数（全市场扫描，休市时保留最近一次结果）。
- **个股**：股票和 ETF 一行一只，价位标尺上能直接看到现价离哪个价位最近、偏差多少；"接近触发"（离价位 1% 以内）会标出来；每个价位还标着"今日可触达 / 今日无法触达"（按昨收 ±10% / 20% / 30% 估算涨跌停），全部价位都碰不到的股票排在最后。
- **指数**：指数提醒单独一屏，和个股互不混淆；指数没有涨跌停限制，所以不显示可触达标记。
- **提醒、事件、渠道、日志**：增删提醒、启停开关、看触发和出错历史、发测试消息、查看后台日志。
- 顶部的"检查间隔"下拉框可以选 5 到 60 秒。
- 快捷键：`N` 添加、`/` 搜索、`1`–`6` 切换页面、`R` 刷新。
- "添加提醒"对话框里先选标的类型：**个股 / ETF** 输入代码，**指数** 从下拉列表里挑。

### 它什么时候检查

- 只在 **A 股交易时段**（交易日 09:15–11:30、13:00–15:00）按检查间隔取行情；休市时每 60 秒做一次轻量检查，不取行情。
- 触发条件是价格**穿越**价位，不是单纯"高于/低于"。添加时如果现价已经在价位的"错误一侧"，页面会提示你。
- 行情请求连续失败 3 次会向你发一条告警；行情源报告没有权限时会立刻告警并停止轮询。

## 数据存在哪

全部在 `~/.stock-alert/`：提醒和状态（`stock-alert.db`）、日志（`logs/`）、密钥（`.env`）、控制面 token（`daemon.token`）。价格只缓存每只股票的最新一条，没有历史行情。详见[配置参考](docs/config-reference.md)和[架构](docs/architecture.md)。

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
