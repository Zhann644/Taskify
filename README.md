# taskify

远程任务托管 CLI：把长时间运行的命令交给常驻服务持有的会话，不占用当前控制台；SSH 断线不中断，任务运行中可以上报状态，客户端可以订阅状态变更。

当前进度：M1 + attach/detach 已实现，并完成 Arch Linux 真机验收（raw mode、Ctrl-]、sudo 交互）。

## 快速开始

```bash
npm install
npm run build

# 终端 A：启动 daemon（默认 127.0.0.1:7420）
node dist/index.js serve

# 终端 B：把 token 写进本地客户端配置
node dist/index.js token --save

# 提交任务后立即返回
node dist/index.js run --name dev:web --cwd /srv/app -- npm run dev:web

node dist/index.js ls
node dist/index.js logs 42 -f
node dist/index.js status 42
node dist/index.js wait 42       # 退出码透传任务退出码
node dist/index.js stop 42
```

安装成全局命令后可直接用 `taskify`：

```bash
npm link
taskify --help
```

## 命令执行方式

- **单个参数默认走 shell**，`&&`、`|`、重定向、循环可以直接写：
  ```bash
  taskify run 'npm run build && npm test'
  taskify run 'for i in 1 2 3; do echo $i; done'
  taskify run 'echo start | tee /tmp/start.log'
  ```
- **多个参数按 argv 直接执行**，不经过 shell：
  ```bash
  taskify run npm run dev:web
  taskify run -- sudo pacman -Syu
  ```
  （示例按 Arch Linux；Debian/Ubuntu 把 `pacman -Syu` 换成 `apt update`）
- 多参数但需要 shell 语义时加 `--shell`：
  ```bash
  taskify run --shell echo one '&&' echo two
  ```
- 单个参数但需要按 argv 直接执行时加 `--argv`（比如带空格的二进制路径）：
  ```bash
  taskify run --argv '/opt/My App/bin/run'
  ```
- `--shell` 和 `--argv` 互斥。命令自身的选项放在 `--` 之后，避免被 taskify 解析。

## Unit（打包好的任务）

unit 定义放在 **daemon 主机**的 `~/.taskify/units`，CLI / Windows / macOS 客户端通过带 token 的 API 共享同一份定义，脚本和 cwd 都在 server 上执行。

```bash
taskify unit list
taskify unit show git-push-retry
taskify run --unit git-push-retry
taskify run --unit git-push-retry -- origin main   # 额外参数 append 给命令
```

位置：

- 默认 `~/.taskify/units`（daemon 用户的 home）
- server 启动参数 `--units-dir <dir>` 或环境变量 `TASKIFY_UNITS_DIR` 可覆盖
- 客户端不再读取本地 `.taskify`

目录结构（server 端）：

```text
~/.taskify/units/<name>/
├── unit.json
└── run.sh        # command 省略时默认执行 ./run.sh
```

`unit.json` 字段：

| 字段 | 说明 |
| --- | --- |
| `name` | 任务显示名；不写时按普通 `run` 从命令生成，写了才覆盖 |
| `description` | `unit list` 展示用 |
| `command` | shell 字符串或 argv 数组；省略时用 `./run.sh` |
| `cwd` | 相对 unit 目录解析；省略时按普通 `run`：CLI 用当前目录，GUI 留空则用 daemon 默认目录 |
| `env` | 额外环境变量 |
| `shell` | 是否强制 shell |
| `timeout` | `30s`/`10m`/`6h`，数字表示毫秒；省略则用普通 run 的默认（不超时） |
| `cols` / `rows` | PTY 尺寸 |
| `backend` | `auto` / `pty` / `pipe` |
| `attach` | 创建后立即 attach |

- unit 是普通 `run` 的参数补丁：**没有写的字段不覆盖普通 run 默认值**
- CLI 参数覆盖 unit：`--name`、`--cwd`、`--timeout`、`--env`、`--backend`、`--cols`、`--rows`、`--attach`
- 数组 command 会 append 额外参数；shell 字符串 command 不允许追加参数，避免注入歧义
- `unit list/show` 需要能连上 server 并携带 token；unit 文件只在 daemon 主机上

### 本机 git-push-retry（~/.taskify）

unit 定义不在仓库里，安装在 **daemon 主机**的 `~/.taskify/units`：

```text
~/.taskify/units/git-push-retry/
├── unit.json
└── run.sh
```

重启 `taskifyd` 后，所有客户端（包括 Windows）都能通过 `taskify unit list` 看到它。

```bash
taskify run --unit git-push-retry
```

- 6 小时超时、指数退避（30s → 300s 封顶）、失败时 `taskify update --state retrying`
- 成功后 `state=done`，任务退出
- 注意：**现在运行会真的尝试 push**；等 GitHub 恢复后再用
- 原 `~/originals-tools/git-push-retry.sh` 的 `[ -n TASKIFY ]` 永远为真（少了 `$` 和引号），unit 版已修正为 `[ -n "${TASKIFY:-}${TASKIFY_TASK_ID:-}" ]`（兼容旧 daemon），并补了引号与退避

## 任务 ID

新任务使用递增数字 ID：`1`、`2`、`42`，直接输入即可：

```bash
taskify logs 42
taskify status 42
taskify ack 42
```

- ID 计数器持久化在 `state.json` 的 `nextId`，删除任务不会复用 ID。
  - 已签收的 ID 若分给新任务，旧脚本、日志引用、SSE 事件过滤会指向错误任务；计数器单调增长，成本只是一个整数。
- 历史 `t_xxxxxx` 格式的任务继续兼容，仍可用原 ID 访问。
- 数字 ID 不是秘密，API 访问仍然依赖 token。

## 任务自更新 + 事件订阅

任务进程会收到四个环境变量：

- `TASKIFY=<id>`：类似 `TMUX` 的存在性标记，值就是任务 ID；存在即表示当前进程在 taskify 任务内
- `TASKIFY_TASK_ID`
- `TASKIFY_TASK_TOKEN`（只能更新/读取自己的任务）
- `TASKIFY_API_URL`

bash 作为任务进程或之后启动的子 shell 都会继承这些变量；嵌套 `taskify run` 会被重写为新任务的 ID。脚本里可以这样判断：

```bash
if [ -n "${TASKIFY:-}" ]; then
  taskify update --state working --message "inside task $TASKIFY"
fi
```

`taskify update` 在任务内会自动读取这些变量，通常不需要手动判断。

循环进程可以在不退出、不占用控制台的情况下上报阶段：

```bash
while true; do
  taskify update --state polling --progress 60 --message "已处理 60%"
  sleep 5
done
```

也可以用 curl（任务里没装 CLI 时）：

```bash
curl -sS -X POST "$TASKIFY_API_URL/v1/tasks/$TASKIFY_TASK_ID/state" \
  -H "Authorization: Bearer $TASKIFY_TASK_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"state":"polling","progress":60,"message":"waiting"}'
```

管理员也可以直接更新指定任务：

```bash
taskify update 42 --state waiting_input --message "等待确认"
```

订阅事件（SSE，支持断线重连与 `Last-Event-ID` 回放）：

```bash
taskify events                     # 所有事件
taskify events --task 42     # 单任务
taskify events --types task.state_updated,task.exited --json
taskify watch 42             # 跟踪到任务结束
```

事件信封包含 `seq/type/at/taskId/data`；未来的 Windows/macOS 客户端可以直接消费这个流发通知。

## 结果保留与签收

任务结束后**不会自动删除**：记录和日志会一直保留，直到你显式签收或删除。

```bash
taskify run --name build -- sh -c 'make && echo done'

taskify ls                 # 默认显示运行中 + 已结束任务，运行中排前面
taskify logs <id>          # 查看结果
taskify logs <id> --new    # 首次记录当前位置，之后只输出新增内容
taskify logs <id> --new -f # 只输出新增内容并继续跟随
taskify status <id>        # 查看退出码、耗时、状态

taskify ack <id>           # 签收：删除该任务记录和日志
taskify ack --all          # 签收所有已结束任务
taskify ack                # 不带参数：只列出待签收任务，不删除
```

- 运行中的任务不能签收，先 `taskify stop <id>`
- `taskify logs <id> --new` 把每个 server/task 的读取 offset 存在客户端 `~/.config/taskify/log-offsets.json`（0600）；首次运行只建立当前位置，不打印历史；`ack`/`rm` 会清理对应 offset
- `taskify rm <id>` 仍保留为强制删除（`--force` 可删运行中任务）
- 签收会广播 `task.acknowledged` 和 `task.removed` 事件，桌面端可以据此清理通知
- 目前没有自动清理策略；`state.json` 和日志只会在 `ack` / `rm` 后减少

## 交互接管（attach）

```bash
taskify attach 42              # 接管终端；Ctrl-] detach，任务继续
taskify attach 42 --read-only  # 只旁听，不发送输入/resize
taskify attach 42 --tail 131072  # 回放最后 128 KiB
taskify run --attach 'npm run dev'  # 提交后立即接管
taskify run --attach 'sudo -S pacman -Syu'  # Arch 交互式 sudo
```

- WebSocket 先回放输出环形缓冲（默认 64 KiB，`--tail` 可调），再切实时流。
- 客户端使用 raw mode；窗口 resize 自动同步；`Ctrl-]` 只断开 WebSocket，不向任务发送信号。
- 多个 attach 客户端共享输入；`--read-only` 只接收输出。
- 只有运行中的任务可以 attach；已结束任务用 `taskify logs` / `status` 查看。

## 向任务输入（send）

```bash
taskify send 42 'Y' --enter              # 回答 Yes/No
taskify send 42 --enter                  # 只发回车（提交已输入内容）

read -rsp 'sudo password: ' PW; echo
printf '%s' "$PW" | taskify send 42 --stdin --enter   # 密码不进 argv
unset PW
```

- `--stdin`：从管道读取直到 EOF，最多 64 KiB；密码不会出现在进程参数和 shell history 里。
- `--wait-for <regex>`：轮询任务日志，匹配到正则后再发送，适合等 `[sudo] password` 提示：
  ```bash
  printf '%s' "$PW" | taskify send 42 --stdin --wait-for 'password' --wait-timeout 30s --enter
  ```
- `--enter` 在 PTY 下追加 `\r`、pipe 下追加 `\n`；如果数据本身以换行结尾则不会重复追加。
- sudo 会关闭回显，发送后终端不会显示密码；用 `taskify logs 42 -f` 或 `attach` 观察结果。
- 交互式任务更推荐 `taskify attach 42`，不用关心输入时机。

## 远程使用（Tailscale）

不做 TLS/反向代理；网络边界是 Tailscale。服务端绑定 Tailscale IP，客户端通过 MagicDNS 或 100.x 地址直连。

```bash
# 服务端：只绑 Tailscale 地址，不要 0.0.0.0
taskify serve --host "$(tailscale ip -4)" --port 7420

# 客户端
taskify config set servers.prod.url http://server.tailnet.ts.net:7420
taskify config set servers.prod.token <token>
taskify config set defaultServer prod

taskify --server prod ls
```

- Tailscale 已经加密链路；不需要再套 TLS。
- token 仍然保留，防止同机浏览器/跨站工具直接调用 daemon。
- 主机防火墙只放行 tailscale0；Tailscale ACL 限制到自己的设备。
- Windows 客户端将复用同一 URL + token。

## Windows 客户端

源码在 [desktop/](desktop/)，Tauri 2 + React + xterm.js。

主窗口只有任务列表：

- **任务列表**：状态、任务名、时间、终端/停止/签收、单任务通知铃铛
- **已结束任务**：额外提供「查看输出」，用 `task_logs` 读取最后 512 KiB 日志并在只读 xterm 中展示，可滚动/复制，不走 attach

设置不是整页，而是从头部齿轮或托盘打开的居中弹窗（约 560px 宽、最大 80vh，内部滚动；Esc、关闭按钮或点遮罩关闭；焦点锁定并在关闭后归还），包含服务器 URL、token 和任务通知订阅。

新建任务弹窗：

- Unit 使用自定义 listbox（方向键/Enter/Esc、点击外部关闭、SVG 选中态），不用原生 select
- 服务器工作目录通过自定义目录选择器浏览 daemon 主机（`/v1/fs`），支持隐藏目录、面包屑、上级、新建文件夹，表单中只读展示已选路径
- 命令使用等宽终端风格编辑器：Tab 缩进 2 空格、Shift+Tab 反缩进、Enter 保持缩进、Ctrl+Enter 提交

- 所有图标为内联 SVG（统一 24 viewBox、stroke、16/18px），不使用 emoji 或字符图标
- 应用图标黑底白色圆角方框+对勾；托盘透明底黑色同款 mark；`cd desktop && npm run icons` 重新生成
- 单实例：第二次启动只聚焦已有窗口/任务列表，不创建第二个托盘或 SSE 连接；开机自启 `--hidden` 行为不变
- 目录选择器使用 `/v1/fs`，需要与最新 server 同步部署

托盘：

- 透明底黑色图标
- 左键打开任务列表，右键菜单打开设置/任务列表/开机自启/退出
- 关闭窗口只是隐藏到托盘；退出走托盘菜单
- 默认**不**开机自启，托盘菜单里可选开启
- 自启写入当前用户 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` 的 `Taskify` 值，命令为 `"当前 exe" --hidden`；失败会弹回设置页显示错误
- 自启是隐藏到托盘，不是打开窗口；Windows 启动应用被禁用或注册表路径过期时会看起来“没效果”，off/on 一次可重写

通知：

- `task.started` / `task.exited` 状态变化触发
- 可控制状态、范围（全部任务 / 仅订阅任务）
- 每个任务行有独立订阅铃铛
- 静音 Windows 系统通知，无提示音、无应用内弹窗

其他：

- Rust 侧负责 HTTP / SSE / WebSocket，admin token 存 Windows Credential Manager，不进入 webview
- 新建任务时可直接选 server-side unit；Unit 列表和远端目录浏览都走 token 保护的 API，不单独做 unit 管理页
- 签收/清空配置使用自定义确认框，不用浏览器 `confirm`
- 单实例插件保证重复点击不会出现两个托盘

构建：

- GitHub Actions：`.github/workflows/windows-client.yml`，`windows-latest` 产出 MSI + NSIS，artifact 名 `taskify-windows`
- 本地（Windows）：Node 22+、Rust、VS Build Tools C++、WebView2，然后 `cd desktop && npm install && npm run tauri build`
- Tauri 不能从 Linux 交叉编译到 Windows，所以本地 Linux 只用于前端构建和开发

最终用户安装：MSI/NSIS + WebView2（Win11 自带；Win10 安装器可自动 bootstrap）。

## 命令

```
serve           启动 daemon
run             提交任务（默认后台，--unit 运行打包任务）
unit            unit list / show，查看 .taskify 模板
ls / status     列表 / 详情（默认包含已结束任务）
logs            日志，-f 跟随，--new 只输出新增
attach          接管运行中任务终端，Ctrl-] detach
update          更新任务状态
events / watch  订阅事件 / 跟踪单任务
wait            等待并按任务退出码退出
stop / kill     优雅停止 / 强杀
ack             签收已结束任务，删除记录与日志
rm              强制删除任务与日志
send            向任务 stdin 写输入（--stdin 安全读取）
token           读取/保存服务端 token（本机）
config          客户端配置
doctor          连通性、PTY、事件序号自检
down            关闭 daemon
```

## 环境要求

- Node.js >= 22.18.0
- Linux / macOS（Windows 走 ConPTY 预编译，尚未验收）

## 开发

```bash
npm run typecheck
npm test
npm run build
```

当前测试：63 个用例，覆盖事件总线、存储恢复、环形缓冲、数字 ID 分配、server 端 unit 解析/API、FS 目录浏览/创建 API、鉴权、客户端配置、logs --new offset、ack/保留语义、attach WebSocket 协议、TASKIFY 环境注入、send 等待匹配，以及进程内 HTTP/SSE 集成。

开发沙箱内 `/dev/pts` 权限受限，无法创建真实 PTY；集成测试与冒烟测试走 pipe backend，真实交互需在普通 Linux 主机验收。

## 重新构建并重载系统服务

目标机已注册 `taskifyd.service` 时，直接运行 [scripts/reload.sh](scripts/reload.sh)：

```bash
./scripts/reload.sh          # 重启前交互确认
./scripts/reload.sh --yes    # 跳过确认（会终止运行中的任务）
```

脚本依次执行 `npm install` → `npm run build` → `npm install -g .`，然后 `sudo systemctl daemon-reload` + `sudo systemctl restart taskifyd`，最后轮询 `/v1/info` 确认服务就绪。需要目标机已有该 unit；服务名、端口、状态目录可通过 `TASKIFY_SERVICE`、`TASKIFY_PORT`、`TASKIFY_STATE_DIR` 覆盖。

## 文档

- [设计文档](docs/DESIGN.md)：架构、协议、状态模型、安全与里程碑
- [TODO / Roadmap](docs/TODO.md)：待办、已知问题与优先级
