# 命令行参考

命令是 `stockalert`。（没有 `sa` 别名：macOS 自带一个 `/usr/sbin/sa`，会冲突。）除 `daemon` 子命令外，`add`、`ls`、`watch`、`ui` 在 daemon 没运行时会自动拉起它，并在 stderr 提示"已启动后台服务 (pid=NNN)"。用全局选项 `--no-autostart` 可以关闭。

## 退出码

| 码 | 含义 |
| --- | --- |
| 0 | 成功 |
| 1 | 一般错误（接口返回错误、找不到股票等） |
| 2 | 用法错误（参数缺失或不合法） |
| 3 | daemon 连不上 |

## 后台服务

| 命令 | 说明 |
| --- | --- |
| `stockalert daemon status [--json]` | 进程号、运行时长、检查间隔、是否开市、自选和提醒数量 |
| `stockalert daemon start` | 后台启动；已在运行则直接报告 |
| `stockalert daemon stop` | 发送 SIGTERM 并等待退出；pidfile 过期会自动清理 |
| `stockalert daemon restart` | 先停再启 |
| `stockalert daemon logs [-n 50] [-f]` | 显示 `~/.stock-alert/logs/daemon.log` 末尾；`-f` 持续跟随 |

## 提醒

代码可以是 6 位数字（按首位推交易所）或带后缀的 `600519.SH` / `000001.SZ` / `830047.BJ`。概念板块用东方财富的板块代码 `BK0877`（PCB）、`BK1128`（CPO概念）这种形式，行情来自东方财富。ETF 也能盯：`512800`（沪市）、`159915`（深市）。指数必须带后缀，可用的是 `000001.SH` 上证指数、`399001.SZ` 深证成指、`399006.SZ` 创业板指、`000300.SH` 沪深300、`000688.SH` 科创50、`000016.SH` 上证50、`000905.SH` 中证500。


```sh
stockalert add 600519 --at 1500 --direction up [--repeat rearm] [--rearm 0.3] [--cooldown 900] [--channel discord mac] [--note "破前高"]
stockalert alerts [--code 600519] [--json]     # 规则及状态：armed / fired / disarmed / expired
stockalert rm 600519 [--at 1500]               # 不带 --at 删除该股票的全部提醒并移出自选
```

- 代码可以写 `600519` 或 `600519.SH`。**添加时会校验代码是否存在**（tushare 优先，退回新浪），不存在返回错误且不会写入。
- `--at` 必须大于 0；`--direction` 必填，`up` 或 `down`；`--repeat` 为 `once`（默认）、`rearm`、`every`。
- 不指定 `--channel` 表示发送到全部渠道。

## 查看

| 命令 | 说明 |
| --- | --- |
| `stockalert ls [--json]` | 表格：代码、名称、现价、涨跌、生效价位、最近价位及距离。尊重 `NO_COLOR`，红涨绿跌 |
| `stockalert watch [--interval 3]` | 前台刷新的 `ls` |
| `stockalert events [--limit 20] [--json]` | 触发和出错历史（测试通知不会留在这里） |
| `stockalert channels [--json]` | 通知渠道列表 |
| `stockalert channels test <id>` | 通过某渠道发一条测试消息，失败时退出码为 1 |
| `stockalert source test <code> [--json]` | 按 daemon 添加提醒时的方式查一次代码：名称、现价、涨跌 |

## 设置

```sh
stockalert config get [pollIntervalSec]
stockalert config set pollIntervalSec 20      # 5–3600 秒的整数，立即生效，重启后保留
```

目前只有 `pollIntervalSec` 可以在运行时修改，其余设置见[配置参考](config-reference.md)。

## 仪表盘

```sh
stockalert ui [--port 19480] [--no-open]
```

前台运行本地服务并打开浏览器，`Ctrl-C` 停止。如果端口已被占用且占用者就是仪表盘（比如已在另一个终端开着），不会报错，直接用浏览器打开它；如果是别的程序占着，会提示换端口（`--port`）。页面功能：盯盘（价位标尺）、提醒、事件、渠道、日志；每个价位标注"今日可触达 / 今日无法触达"（见下），全部价位都无法触达的股票排在盯盘列表最后；检查间隔下拉框（5、10、20、30、40、50、60 秒）；添加提醒时实时预览名称和现价。快捷键：`N` 添加、`/` 搜索、`1`–`5` 切换页面、`R` 刷新。

### 今日是否可触达

页面按**参考价 ±10%、保留 2 位小数**粗略估算今日涨跌停价：行情是今天的就用昨收，行情还是上个交易日的（开盘前、周末）就用最近收盘价。价位落在 `[跌停价, 涨停价]` 内标"今日可触达"（绿色），超出范围标"今日无法触达"（琥珀色）。鼠标悬停在标签上能看到估算的涨跌停价。

这是估算：ST 股（5%）、创业板和科创板（20%）、北交所（30%）以及新股上市初期的涨跌幅限制都和 10% 不同，对这些股票标签只能作参考；没有行情的股票不标注。
