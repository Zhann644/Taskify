# Taskify 设计文档

> 状态：v0.4（M1 已实现；M2 attach/detach 已完成 Arch 真机验收：raw mode、Ctrl-]、sudo 交互）
> 日期：2026-12-12
> 定位：**远程任务托管** —— 一个常驻服务托管长时间运行的命令，CLI 作为客户端提交、观测、介入和退出。

---

## 1. 背景与目标

### 1.1 要解决的问题

在远程机器上跑长任务时，直接在当前终端里执行有两个根本问题：

1. **任务绑在终端上**：SSH 断线、终端关闭、笔记本合盖，命令会收到 SIGHUP；`apt` 这类需要一个 TTY 的交互式命令在断线后容易卡在 debconf 提示上。
2. **长时间占用控制台**：`npm run dev:web` 会把当前终端占住，没法继续做别的事。

Taskify 把「命令的执行」从「你的终端」里拆出来：

| 诉求 | 设计回应 |
| --- | --- |
| 不占用控制台 | `taskify run` 提交后立即返回，任务由常驻服务持有 |
| 断线不中断 | PTY 由服务进程持有，SSH 断线只影响客户端 |
| 远程可用 | 服务端 + 客户端通过 HTTP/WS 通信，支持多服务器配置 |
| 关键时能介入 | `taskify attach` 直接接管终端输入输出，`taskify send` 注入按键 |
| 能够退出 | `Ctrl-]` 分离，任务继续运行；可多次重连 |
| 事后可查 | 输出同时写入日志文件，环形缓冲支持重连回放 |
| 结果不丢 | 任务结束不自动删除，默认 `ls` 可见；`taskify ack` 签收后才清理记录和日志 |
| 任务运行中可上报状态 | 任务通过注入的 `TASKIFY_*` 环境变量 + `taskify update` 更新 `state/message/progress/data`，进程继续运行 |
| 未来客户端订阅 | `GET /v1/events` SSE 事件流，支持 Last-Event-ID 回放；桌面端（Windows/macOS）订阅后自行发通知 |

### 1.2 典型场景

```bash
# 远程机器上跑开发服务器，不占终端
taskify run --name dev:web --cwd /srv/app -- npm run dev:web

# 升级 tailscale：apt 需要 TTY，SSH 掉线也不会假死（Arch 对应 sudo pacman -Syu）
taskify run --name ts-upgrade -- sudo apt-get install -y tailscale

# 随时介入
taskify attach 42        # Ctrl-] 退出，任务继续
taskify send 42 'Y' --enter   # 回答交互式提示

# 循环进程运行中上报状态（进程不需要退出）
taskify update --state polling --progress 60 --message "已处理 60%"

# 订阅状态变更；未来桌面端消费同一事件流发通知
taskify events --task 42

# 远程操作
taskify --server prod ls
taskify --server prod attach 42
```

### 1.3 非目标（v1 明确不做）

- Web UI、多租户、RBAC、审计平台
- DAG / 任务编排 / 分布式调度
- 服务进程重启后会话继续存活（见 §4.5，列入 v2）
- 浏览器端 attach（WS 仅面向 CLI 客户端）

---

## 2. 总体架构

```
┌──────────────────────────┐        HTTPS / WSS         ┌──────────────────────────────────────┐
│  taskify CLI (客户端)     │  ───────────────────────►  │  taskify daemon (服务端，常驻)        │
│                          │                            │                                      │
│  · 参数解析 / 配置        │  ◄───────────────────────  │  · HTTP API（任务 CRUD / 输入 / 信号） │
│  · HTTP 客户端            │        JSON / 二进制帧       │  · WebSocket attach 流                │
│  · WS attach + raw mode  │                            │  · SessionManager + 环形缓冲 + 日志     │
│  · detach 键拦截          │                            │  · TaskStore（state.json 原子写）      │
└──────────────────────────┘                            │  · PTY backend（node-pty）             │
                                                        └───────────────┬──────────────────────┘
                                                                        │ forkpty / pipes
                                                                        ▼
                                                           ┌─────────────────────────┐
                                                           │  用户命令进程组           │
                                                           │  npm run dev:web / apt  │
                                                           └─────────────────────────┘
```

### 2.1 组件职责

- **taskify daemon**：唯一持有任务进程和 PTY 的实体。负责生命周期、输出缓冲、日志落盘、鉴权、并发限制。
- **taskify CLI**：无状态客户端，只负责「发请求 / 显示 / 转发终端字节」。所有任务状态都在服务端。
- **PTY backend**：默认 `node-pty` 提供真正的伪终端；受限环境（如容器里 `/dev/pts` 不可用）自动降级为 pipe backend。

### 2.2 部署形态

1. **同机**：daemon 监听 `127.0.0.1:7420`，CLI 直连。默认即可用。
2. **Tailscale/VPN（推荐，单用户）**：daemon 只绑 Tailscale IP，客户端通过 MagicDNS/100.x 直连；token 继续保留，Tailscale ACL + 主机防火墙限制来源。
   ```bash
   taskify serve --host "$(tailscale ip -4)" --port 7420
   ```
   不做 TLS、反向代理、多用户。
3. **systemd 常驻**：daemon 必须脱离登录会话（`systemd` 或 `--daemon` 的 setsid），否则 SSH 退出可能把它一起带走。

---

## 3. 技术选型

| 组件 | 选择 | 理由 |
| --- | --- | --- |
| 运行时 | Node.js ≥ 22.18 | 依赖的实际下限：commander 15 / tsup 9 / vitest 5 |
| 语言 | TypeScript 7，`strict` | 类型安全，便于协议与状态机建模 |
| 构建 | tsup 9（esbuild） | 单文件 ESM 产物、shebang 保留、构建快 |
| CLI 解析 | commander 15 | 子命令、帮助、参数校验成熟 |
| 服务端 HTTP | `node:http` | 路由面很小，不引入框架 |
| 流式传输 | `ws` 8 | attach 的全双工原始字节通道 |
| PTY | `@homebridge/node-pty-prebuilt-multiarch` 0.15 | N-API + 自带 linux-x64/arm64/musl/darwin/win 预编译，无需本机编译工具链 |
| 测试 | vitest 5 | 单元 + 进程内集成测试 |

### 3.1 为什么不用 tmux / systemd-run

- **tmux/screen**：本身也是 PTY 持有者，能保活；但作为外部依赖，控制模式（`tmux -C`）协议复杂，attach 仍需要 TTY，且输出是 pane 级而非字节级。
- **systemd-run**：适合托管，但拿不到终端字节流，无法 attach/交互。
- **node-pty 常驻服务**：字节级控制、可回放、可 resize、跨平台，单依赖即可覆盖 v1。

### 3.2 环境限制（重要）

当前开发沙箱内 `/dev/pts/ptmx` 权限受限（`forkpty(3) failed`，`script` 也报 Permission denied），**本机无法真实创建 PTY**。这带来两个约束：

- 开发/测试默认走 **pipe backend**，PTY 相关集成测试通过能力探测自动跳过；
- 真实 PTY 行为（交互式 sudo、resize、Ctrl-C 信号组）已在普通 Linux 主机（Arch）完成 attach/sudo 验收；Ctrl-C 与进程组终止可继续补测。

代码层不因此降级：`pty` backend 是默认首选项，运行期 spawn 失败才回退 pipe。

---

## 4. 任务与进程模型

### 4.1 状态机

```
                  spawn 成功
   [created] ──────────────────► [running] ── exit(0) ─────► [exited]
        │                          │   │
        │                          │   └─ exit(!=0) ──────► [failed]
        │                          │
        │                          ├─ stop/kill/timeout ──► [killed]
        │                          │
        └─ spawn 失败 ─────────────► [failed]

   daemon 重启时仍为 running ─────► [lost]   （PTY 已随进程销毁）
```

- `starting` 仅存在于内存中的极短窗口，落盘可见状态从 `running` 开始。
- `killed`：由 `stop` / `kill` / 超时触发。
- `lost`：daemon 恢复时发现上次未正常结束的任务，保留日志供排查。
- **生命周期与任务状态分离**：`status` 只由 daemon 维护；任务自身可更新的是 `state/message/progress/data`（见 §4.6）。

### 4.2 两种 backend

| | `pty`（默认） | `pipe`（降级） |
| --- | --- | --- |
| 实现 | node-pty forkpty | `child_process.spawn` + 合并 stdout/stderr |
| TTY | 有，debconf/进度条/TUI 正常 | 无，交互式程序可能挂起 |
| resize | 支持 | 忽略 |
| attach | 原始终端字节流 | 原始输出流（无回显、无行编辑） |
| 触发 | 默认 | PTY 不可用或 `--backend pipe` |

`--backend auto|pty|pipe`，默认 `auto`：先试 pty，失败记录警告并降级。任务的 `mode` 字段会落盘，`taskify status` 中可见。

### 4.3 进程组与信号

- 子进程以独立会话/进程组启动（`setsid`）。
- `stop` 默认向**进程组**发 SIGTERM（`kill(-pid)`），5 秒后 SIGKILL；避免只杀掉 shell 而留下 npm/apt 子进程。
- `attach` 里按 Ctrl-C 时，字节 `0x03` 被写入 PTY，由终端驱动向**前台进程组**发 SIGINT —— 这是 PTY 相对于 pipe 的关键优势。
- `taskify kill` 直接 SIGKILL 进程组。

### 4.4 服务进程自身生命周期

- `taskify serve`：前台运行，适合 systemd。
- `taskify serve --daemon`：以 `detached: true` + `setsid` 重新拉起自身，stdio 重定向到 state 目录日志，写 `server.pid`；`taskify down` 停止。
- `SIGTERM/SIGINT`：停止接收新任务 → 关闭 WS（1001）→ 进程组 SIGTERM（5s 后 SIGKILL）→ 落盘 → 退出。
- **daemon 必须独立于 SSH 会话**，这是「不占用控制台 + 断线不中断」的前提。

### 4.5 已知限制：daemon 重启不保活

PTY 是 daemon 进程内的资源，daemon 退出时内核会关闭 master fd，子进程收到 SIGHUP。因此 v1 中：

- SSH 断线 / CLI 退出 ✅ 任务继续；
- `systemctl restart taskify` / daemon 崩溃 ❌ 任务终止，重启后标记 `lost`。

v2 方案：每个任务拆出一个独立的 session supervisor 进程持有 PTY，daemon 通过 Unix socket 代理；daemon 重启后重新接管 socket。这会显著增加复杂度，v1 先用 systemd `Restart=on-failure` 兜底。

### 4.6 任务自更新（自带状态上报）

长任务往往有自己的阶段：`cloning → building → waiting-approval → polling`。这些不应该混进生命周期 `status`，否则「进程还在跑」和「阶段完成」会冲突。因此任务模型分两层：

| 字段 | 归属 | 含义 |
| --- | --- | --- |
| `status` | daemon | 生命周期：`running / exited / failed / killed / lost`，任务不可写 |
| `state` | 任务 | 自定义阶段，如 `building`、`waiting_input`、`polling` |
| `message` | 任务 | 一句人类可读说明，≤ 500 字符 |
| `progress` | 任务 | `0–100` 或 `null`，用于进度条 |
| `data` | 任务 | 任意 JSON 对象，≤ 8 KiB，供上层业务自定义 |
| `revision` | daemon | 每次状态变更自增，客户端可据此去重/排序 |
| `updatedAt` | daemon | 最近一次变更时间 |

任务内部拿到的注入环境变量：

| 变量 | 用途 |
| --- | --- |
| `TASKIFY` | 任务 ID，同时作为类似 `TMUX` 的存在性标记；bash/子 shell 会继承 |
| `TASKIFY_TASK_ID` | 当前任务 ID（显式命名，与 `TASKIFY` 同值） |
| `TASKIFY_TASK_TOKEN` | **任务级** token，只能更新/读取自己（不能 ls/kill/attach 其他任务） |
| `TASKIFY_API_URL` | 服务端本地 API 地址，默认 `http://127.0.0.1:<port>` |

循环里使用：

```bash
if [ -n "${TASKIFY:-}" ]; then
  taskify update --state polling --progress 60
fi
```

- 任务不传 `taskId` 时，`taskify update` 自动读取注入的环境变量，使用任务级 token 上报；
- 管理员也可以 `taskify update 42 --state ...`（走普通客户端配置）；
- 任务**不能**把自己的 `status` 改成 `exited`，生命周期以进程退出为准；
- 速率限制：每任务约 20 次/秒，超出返回 `429`；`data` 超过 8 KiB 返回 `400`。

---

## 5. CLI 设计

### 5.1 命令树

```
taskify
├── serve                   启动 daemon（--daemon 后台）
├── down                    停止 daemon
├── run [-- cmd...]         提交任务（默认 detach，--unit 运行打包任务）
│     --name <n>  --cwd <p>  --env K=V  --shell|--argv
│     --unit <name>  --timeout <dur>  --cols/--rows  --backend
│     --attach（提交后立即 attach）  --wait（等待结束并返回退出码）
├── unit list|show          查看 server 端 ~/.taskify/units
├── ls [--running] [--all]  列出任务（默认含已结束任务，运行中优先）
├── status <id> [--json]    查看单任务详情
├── logs <id> [--tail N] [--new] [-f]
├── attach <id> [--read-only] [--tail N]
├── send <id> [data...] [--enter] [--stdin] [--wait-for regex]
├── update [id]             更新 state/message/progress/data（任务内可省略 id）
├── events [--task <id>]    订阅事件流（--types 过滤，--json 输出 NDJSON）
├── watch <id>              跟踪单任务状态，结束即退出
├── wait <id>               等待结束，返回任务退出码
├── stop <id>               优雅停止（SIGTERM → 5s → SIGKILL）
├── kill <id>               强制 SIGKILL
├── rm <id> [--force]       强制删除（运行中需 force）
├── ack [id...] [--all]     签收已结束任务，删除任务记录与日志
├── token [--show]          查看/生成服务端 token（本机）
├── config get|set|list     客户端服务器配置
├── doctor                  连通性、版本、PTY 能力自检
└── version
```

### 5.2 关键行为

- **`run` 默认不占用控制台**：打印任务 ID、名称、状态和 attach 提示后立即退出。
- **`run` 的命令模式**：单参数默认经 shell 执行（支持 `&&`、`|`、重定向、循环），多参数默认按 argv 直连；`--shell` / `--argv` 可强制覆盖，两者互斥。命令自身选项放在 `--` 之后。
- **`attach` 是终端接管**：客户端 `setRawMode(true)`，WS 二进制帧 ↔ 本地终端；`Ctrl-]`（0x1D）被客户端拦截为 detach，**不发送给任务**；detach 后任务继续运行。
- **窗口 resize**：客户端监听 `process.stdout` 的 `resize` 事件，发送 `{type:"resize",cols,rows}` 控制帧。
- **多个 attach 客户端**：输出广播；输入默认共享（tmux 风格），`--read-only` 可只读旁听。最后一个客户端 detach 不影响任务。
- **`logs` 与 `attach` 的区别**：`logs` 读日志文件（可管道、可 `-f`、`--new` 只输出上次读取后的增量；offset 按 server/task 存在客户端 `log-offsets.json`，`ack`/`rm` 清理），`attach` 是实时交互流并回放内存环形缓冲。
- **`send`**：把字符串写入 PTY/stdin；`--enter` 在 PTY 下追加 `\r`、pipe 下追加 `\n`；`--stdin` 从管道读到 EOF（避免密码进 argv/history）；`--wait-for <regex>` 轮询日志直到匹配再发送，`--wait-timeout` 默认 30s。
- **`update`**：任务内调用时自动使用注入的 `TASKIFY_TASK_ID/TOKEN/API_URL`；也支持管理员指定任务 ID。更新立即落盘并广播 `task.state_updated` 事件。
- **`events`**：消费 SSE，断线自动重连并携带 `Last-Event-ID`；服务端无法补齐时收到 `server.reset`，客户端可用 `ls` 重新对齐。`--task` 过滤单任务，`--types` 过滤事件类型。新连接会先收到缓冲内的最近事件。
- **`watch`**：`events --task <id>` 的便捷形式，遇到 `task.exited` 自动退出并打印最终状态。
- **结果保留**：任务进入终态后记录和日志保留，`ls` 默认同时显示运行中与已结束任务（运行中优先，已结束按更新时间倒序），方便回看结果。
- **`ack`**：签收已结束任务，删除任务记录和日志；`ack --all` 清理全部已结束任务；不带参数时只列出待签收任务。运行中的任务拒绝签收，必须先 `stop`/`kill`。签收广播 `task.acknowledged` 与 `task.removed`。
- **`rm`**：强制删除通道，`--force` 可终止并删除运行中任务；日常使用 `ack` 更安全。

### 5.3 退出码

| 码 | 含义 |
| --- | --- |
| 0 | 成功 |
| 1 | 一般运行错误 |
| 2 | 参数/用法错误 |
| 3 | 连接失败或鉴权失败 |
| 4 | 任务不存在 |
| 128+N | `wait` 的任务被信号 N 终止 |
| 任务退出码 | `wait` / `run --wait` 透传 0–255 |

### 5.4 输出

- 默认人类可读：颜色 + 表格；`--json` 输出稳定 JSON 供脚本消费。
- `NO_COLOR` 生效；非 TTY 自动关闭颜色。
- 错误统一 `taskify: <message>` 前缀，连接类错误附带排查建议（`taskify doctor`）。

### 5.5 Unit 模板

Unit 定义放在 **daemon 主机**的 `~/.taskify/units`（或 `TASKIFY_UNITS_DIR` / `serve --units-dir`），所有客户端通过 token 保护的 API 共享：

```text
~/.taskify/units/git-push-retry/
├── unit.json
└── run.sh
```

```json
{
  "name": "git-push-retry",
  "description": "Retry git push with exponential backoff",
  "command": ["./run.sh"],
  "cwd": "../../../Taskify",
  "timeout": "6h"
}
```

- `GET /v1/units` 返回摘要；`GET /v1/units/:name` 返回 server 解析后的 command/cwd/shell/timeout。
- CLI `unit list/show` 走 API；`run --unit` 拉取定义后应用 CLI 覆盖项并创建任务。
- `command` 为字符串时默认 shell；数组默认 argv；省略时用 `./run.sh`。
- `command` 数组支持运行后追加参数：`taskify run --unit git-push-retry -- origin main`。
- `cwd` 相对 unit 目录解析；省略时按普通 run 处理：CLI 使用当前目录，GUI 留空则用 daemon 默认目录。
- `name` 省略时使用普通 `run` 的命令派生名称，不强制使用 unit key。
- `timeout` 省略时使用普通 `run` 的默认值（不超时）。
- 其他未填写字段都不覆盖普通 run 的默认参数；unit 只是参数补丁。
- CLI 参数覆盖 unit 字段；`unit.json` 未知字段报错。
- 内置示例 `git-push-retry` 安装在本机 `~/.taskify/units`：6h 超时、30s→300s 指数退避、任务内更新 state，修复了原脚本 `[ -n TASKIFY ]` 永远为真的问题。

### 5.6 Windows 客户端

`desktop/` 是 Tauri 2 + React + xterm.js 客户端：

- Rust 侧统一持有 HTTP、SSE、WebSocket 连接；token 存 Windows Credential Manager，不返回给前端。
- 主窗口只保留黑白灰任务列表；设置是从头部齿轮或托盘打开的居中弹窗（约 560px 宽、最大 80vh、内部滚动，Esc/关闭按钮/遮罩关闭，焦点锁定并在关闭后归还），不展示 cwd/command 等详细信息。
- 所有 UI 图标为统一 `Icon` 组件输出的内联 SVG（24 viewBox、stroke、16/18px），不使用 emoji 或字符图标；任务行约 52px，控件保持紧凑。
- 应用图标为黑底白色圆角方框+对勾；托盘为透明底黑色同款 mark；`cd desktop && npm run icons` 生成 32x32.png、128x128.png、多尺寸 icon.ico 与 tray-icon.png。
- 新建任务/运行 unit、attach 终端、stop、ack；签收/清空使用自定义确认框。
- 任务行对已结束任务提供「查看输出」：通过 `GET /v1/tasks/:id/logs` 读取最后 512 KiB，在只读 xterm 中渲染，支持滚动/复制；不调用 attach（非 running 会 409），也不恢复详情页。
- Unit 选择使用自定义 listbox（方向键/Enter/Esc、点击外部关闭、SVG 选中态），不使用原生 select。命令输入使用自写等宽 `CodeEditor`（Tab 插入 2 空格、Shift+Tab 反缩进、Enter 保持当前行缩进、Ctrl+Enter 提交）。
- 服务器工作目录使用自定义目录选择器：调用 token 保护的 `/v1/fs` 浏览 daemon 主机目录，提供面包屑、上级、隐藏目录开关、内联新建文件夹；表单里只读展示已选路径，空值表示 daemon 默认目录。Unit 的 cwd 会预填且可修改。
- 单实例由 `tauri-plugin-single-instance` 保证：第二次启动只聚焦已有窗口并切到任务列表，不创建第二个托盘、窗口或 SSE 连接；开机自启仍带 `--hidden`，手动第二次启动会显示主窗口。
- 托盘：透明底黑色图标，左键任务列表，右键任务列表/设置/开机自启/退出；关闭窗口隐藏到托盘。
- 开机自启默认关闭，仅托盘菜单勾选；自启时带 `--hidden`。
- 任务状态通知：状态、范围（全部/仅订阅）和单任务铃铛控制；静音 Windows toast。
- SSE 断线重连带 `Last-Event-ID`；5s 轮询兜底。
- GitHub Actions `windows-latest` 直接 `npm run tauri build` 构建 MSI/NSIS。
- 还没有自动更新、任务详情/元数据页、unit 编辑 UI。

---

## 6. 协议设计

传输选择 **HTTP + WebSocket**：控制面可被 `curl` 调试、客户端实现简单；数据面用 WS 做全双工字节流。链路加密交给 Tailscale/WireGuard，不内置 TLS，也不依赖反向代理。

### 6.1 鉴权

- 所有请求带 `Authorization: Bearer <token>`；WS 握手同样使用该头。
- token：32 字节随机数，base64url；服务端存 `0600` 文件，首次启动自动生成并打印一次。
- 比较使用 `crypto.timingSafeEqual`；日志与错误信息中永不回显 token。
- 默认只监听 `127.0.0.1`；监听非回环地址时打印醒目警告，推荐只绑 Tailscale IP 并由 Tailscale ACL/防火墙限制来源。

### 6.2 HTTP API

任务 ID 为递增数字（`1`、`2`、`42`），`nextId` 持久化在 `state.json`，删除任务不会复用；历史 `t_xxxxxx` 继续接受，保证旧数据可访问。不复用是为了避免旧脚本、日志引用、SSE 事件过滤把新任务误当成已签收的旧任务；计数器单调增长的成本只是一个整数。数字 ID 便于人工输入，但不作为秘密，访问仍依赖 token。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/v1/tasks` | 创建任务 |
| GET | `/v1/tasks?all=1&status=running` | 列表 |
| GET | `/v1/tasks/:id` | 详情 |
| DELETE | `/v1/tasks/:id?force=1` | 删除（运行中需 force） |
| POST | `/v1/tasks/:id/input` | 写入 stdin |
| POST | `/v1/tasks/:id/resize` | 调整 PTY 尺寸 |
| POST | `/v1/tasks/:id/signal` | 发送信号 |
| POST | `/v1/tasks/:id/state` | 任务自更新状态（任务 token 或管理员） |
| POST | `/v1/tasks/:id/ack` | 签收已结束任务，删除记录与日志（管理员） |
| GET | `/v1/tasks/:id/logs?tail=65536&offset=N` | 原始日志（`text/plain`，支持偏移续读） |
| GET | `/v1/events?task=&types=` | SSE 事件订阅（支持 Last-Event-ID） |
| GET | `/v1/units` | 服务端 unit 列表（管理员 token） |
| GET | `/v1/units/:name` | 服务端 unit 详情（管理员 token） |
| GET | `/v1/fs?path=&hidden=1` | 浏览 daemon 主机目录（管理员 token，仅目录） |
| POST | `/v1/fs/mkdir` | 新建一级目录（管理员 token） |
| GET | `/v1/info` | 版本、平台、PTY 能力、任务计数 |
| POST | `/v1/admin/shutdown` | 关闭 daemon |

目录浏览 API（桌面端目录选择器使用）：

- `GET /v1/fs?path=<绝对路径或~>&hidden=1`：默认 daemon home；`~`/`~/...` 和绝对路径均支持；返回 `{ path, parent, home, entries: [{ name, path, hidden }], truncated }`。只返回目录，默认过滤点文件；单次最多 500 项，超过时 `truncated=true`。
- `POST /v1/fs/mkdir`：接受 `{ parent, name }` 或 `{ path }`，只创建一级目录。`name` 不能为空，不能含 `/`、`\`、`..`，长度不超过 255；返回 `{ ok: true, path }`。
- 错误：非法/不存在/非目录/父目录缺失为 `400`，权限不足为 `403`，重名冲突为 `409`。任务级 token 无权访问，必须管理员 token。

创建任务请求：

```json
{
  "command": ["npm", "run", "dev:web"],
  "shell": false,
  "cwd": "/srv/app",
  "env": { "NODE_ENV": "development" },
  "name": "dev:web",
  "cols": 120,
  "rows": 30,
  "timeoutMs": 0,
  "backend": "auto"
}
```

任务对象：

```json
{
  "id": "42",
  "name": "dev:web",
  "command": ["npm", "run", "dev:web"],
  "shell": false,
  "cwd": "/srv/app",
  "status": "running",
  "mode": "pty",
  "pid": 48213,
  "cols": 120,
  "rows": 30,
  "createdAt": "2026-12-12T06:10:00.000Z",
  "startedAt": "2026-12-12T06:10:00.120Z",
  "endedAt": null,
  "exitCode": null,
  "signal": null,
  "timeoutMs": 0,
  "state": "building",
  "message": "已编译 42/100",
  "progress": 42,
  "data": { "stage": "compile" },
  "revision": 7,
  "updatedAt": "2026-12-12T06:12:03.000Z",
  "logFile": "logs/42.log"
}
```

错误格式与状态码：

```json
{ "error": { "code": "not_found", "message": "task 42 not found" } }
```

`400` 参数错误 / `401` 鉴权失败 / `404` 不存在 / `409` 状态冲突 / `429` 并发超限 / `500` 内部错误。

### 6.3 WebSocket attach

`GET /v1/tasks/:id/attach?replay=65536&readonly=0`（升级为 WS）

- **握手**：服务端回 `hello` 文本帧 `{type:"hello",id,status,cols,rows,mode}`；
- **回放**：按字节回放环形缓冲尾部（默认全部，最多 256 KiB），再切实时流；
- **服务端 → 客户端**：二进制帧 = PTY 原始输出；
- **客户端 → 服务端**：二进制帧 = 键盘输入（原样写入 PTY）；
- **控制帧**：文本 JSON —— `{"type":"resize","cols":120,"rows":40}`、`{"type":"ping"}`、`{"type":"exit","code":0,"signal":null}`；
- **背压**：单客户端 `bufferedAmount` 超过 4 MiB 就断开该客户端，不影响任务；
- **心跳**：30s ping/pong，清理死连接；
- **断开**：WS close 即 detach，不发送任何信号给任务。

### 6.4 客户端配置

`~/.config/taskify/config.json`（`0600`）：

```json
{
  "defaultServer": "local",
  "servers": {
    "local": { "url": "http://127.0.0.1:7420", "token": "..." },
    "prod":  { "url": "https://server:7420", "token": "...", "ca": "/path/ca.pem" }
  }
}
```

优先级：命令行 `--server` > `TASKIFY_SERVER` > `defaultServer`。
`TASKIFY_TOKEN` 可覆盖 token。`--server` 也接受完整 URL。

### 6.5 服务端环境变量与 PATH（易踩坑）

daemon 继承**启动它的进程**的环境。用 systemd 启动时环境很干净，可能出现 `npm: not found`：

- systemd unit 里显式设置 `Environment=PATH=/usr/local/bin:/usr/bin:/bin`（含 nvm 时自行补全）；
- 或 `taskify serve` 前 `source ~/.profile`；
- 任务级可用 `--env PATH=...` 覆盖。

v2 再考虑 `--env-file` 与登录 shell 初始化。

### 6.6 事件订阅（SSE）

`GET /v1/events?task=<id>&types=task.created,task.state_updated`

- 响应 `text/event-stream`；每个事件包含 `event:`（类型）、`id:`（全局递增 seq）、`data:`（JSON 信封）。
- 客户端断线重连带 `Last-Event-ID`，服务端从内存环形事件缓冲（默认 2000 条）回放；无法补齐时先发 `server.reset`，客户端应重新 `GET /v1/tasks` 对齐。
- 新连接（无 `Last-Event-ID`）回放缓冲内的最近事件，便于 `watch` 等订阅者看到连接前的状态；客户端按 `seq` 去重。
- 心跳：每 15 秒一行 `: ping`；SSE 直连 Tailscale，不经过缓冲代理。
- 支持 `task` 与 `types` 过滤；任务级 token 只能订阅自己的事件。
- 事件缓冲只保存在内存；离线太久的客户端用 `GET /v1/tasks?updatedSince=<ISO>` 做增量对齐。

事件类型（v1，新增视为向后兼容）：

| 类型 | 触发时机 | data 关键字段 |
| --- | --- | --- |
| `server.ready` | daemon 启动完成 | `version`, `instanceId` |
| `server.stopping` | 开始优雅退出 | `instanceId` |
| `task.created` | 任务记录创建 | `task` |
| `task.started` | 子进程启动 | `task` |
| `task.state_updated` | 任务自更新 | `state/message/progress/data/revision/updatedAt` |
| `task.exited` | 进程结束 | `status/exitCode/signal/endedAt` |
| `task.acknowledged` | 用户签收 | `id` |
| `task.removed` | 记录被删除 | `id` |

事件信封示例：

```json
{
  "seq": 42,
  "type": "task.state_updated",
  "at": "2026-12-12T06:12:03.000Z",
  "taskId": "42",
  "data": {
    "state": "polling",
    "message": "已处理 120 条",
    "progress": 60,
    "data": { "queue": 12 },
    "revision": 8,
    "updatedAt": "2026-12-12T06:12:03.000Z"
  }
}
```

SSE 帧：

```
event: task.state_updated
id: 42
data: {"seq":42,"type":"task.state_updated",...}

```

> 浏览器原生 `EventSource` 不能设置 `Authorization` 头；v1 面向 CLI 与桌面客户端（可带 header）。Web UI 以后通过同源代理或短时 ticket 解决。

### 6.7 任务自更新 API 与任务 token

`POST /v1/tasks/:id/state`

```json
{ "state": "building", "message": "编译中", "progress": 42, "data": { "stage": "compile" } }
```

- 字段均可选，但至少一个；`state` 匹配 `^[a-z0-9][a-z0-9._:-]{0,63}$`；`progress` 为 0–100 或 `null`；`data` ≤ 8 KiB；`message` ≤ 500 字符。
- 成功返回更新后的完整任务；`revision` 自增并广播 `task.state_updated`。
- 鉴权：管理员 token，或该任务的**任务级 token**。任务 token 只能用于：`POST/GET` 自己的 `/v1/tasks/:id`、`/state`、`/logs`、`/events`；不能列表、操作其他任务或关闭 daemon。
- 任务 token 只存在内存（任务结束后失效），不落盘；`data` 会随 `state.json` 落盘。

任务内部可直接用 curl（无需安装 CLI）：

```bash
curl -sS -X POST "$TASKIFY_API_URL/v1/tasks/$TASKIFY_TASK_ID/state" \
  -H "Authorization: Bearer $TASKIFY_TASK_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"state":"polling","progress":60}'
```

### 6.8 内部事件接口（预留扩展点）

服务端内部不把 SSE 写死，而是发布到 `EventBus`，由可插拔的 sink 消费：

```ts
interface EventBus {
  publish<K extends TaskEventType>(type: K, data: EventPayloads[K], taskId?: string): ServerEvent;
  subscribe(listener: (event: ServerEvent) => void): () => void;
  replayAfter(seq: number): { reset: boolean; events: ServerEvent[] };
}

interface EventSink {
  name: string;
  start(bus: EventBus): Promise<void> | void;
  stop(): Promise<void> | void;
}
```

v1 只实现 `SseSink`（现由路由直接消费，后续可抽出）。预留的 sink：

- **WebhookSink**：把事件 POST 到用户配置的 URL（桌面端/IM 机器人）；
- **DesktopBridgeSink**：本地 Unix socket / 命名管道，供 Windows/macOS 托盘程序订阅；
- **LogSink**：事件追加到 `events.ndjson`，支持重启后回放。

事件 schema 版本随 `/v1/info` 暴露，只做加法变更；客户端忽略未知字段与未知事件类型。

---

## 7. 持久化与可观测性

### 7.1 目录布局

```
$XDG_STATE_HOME/taskify/            # 默认 ~/.local/state/taskify，可用 TASKIFY_STATE_DIR 覆盖
├── state.json                      # schemaVersion + tasks[]，tmp+rename 原子写
├── token                           # 0600
├── server.pid                      # --daemon 模式
├── server.log                      # --daemon 模式 stdout/stderr
└── logs/
    └── 42.log                # 原始字节输出
```

### 7.2 内存与磁盘

- **环形缓冲**：每任务 256 KiB（可配置），用于 attach 快速回放；32 个并发任务上限约 8 MiB。
- **日志文件**：`createWriteStream` 追加；超过 10 MiB 轮转为 `.1`，更早的丢弃；`write()` 返回 false 时暂停 PTY，`drain` 后恢复。
- **持久化时机**：状态迁移时写 `state.json`；任务自更新采用 200ms 防抖合并写，任务结束/daemon 退出时强制 flush。`state/message/progress/data/revision` 一并落盘。
- **结果保留**：任务进入终态后记录和日志不会自动删除，默认保留到用户显式 `ack`（签收）或 `rm`；当前没有 TTL 自动清理，`state.json` 只在签收/删除后缩小。
- **ID 计数器**：`nextId` 随 `state.json` 落盘，删除任务不回退；旧 state 没有 `nextId` 时从最大数字 ID + 1 恢复。
- **事件缓冲不落盘**：事件环形缓冲只存在内存（默认 2000 条）；需要离线回放的场景用 `updatedSince` 或未来的 `LogSink`。
- **env 不落盘**：`state.json` 只记录 env 的键名，避免 secret 泄漏；重启后不恢复任务，因此无需回放 env。任务 token 也不落盘。

### 7.3 恢复

启动时读取 `state.json`：

1. 校验 schemaVersion；
2. 所有 `running` → `lost`，`endedAt` 补当前时间；
3. 孤儿日志保留（按 id 可查）；
4. 不自动清理已结束任务；由 `taskify ack` / `rm` 显式清理，未来如需 TTL 应作为显式配置。

---

## 8. 关键时序

### 8.1 提交任务

```
CLI                          daemon                        PTY/child
 │ POST /v1/tasks              │                              │
 │────────────────────────────►│ 校验 → 分配 id → spawn       │
 │                             │─────────────────────────────►│
 │◄────────────────────────────│ 201 {task}                   │
 │ 打印 id 并退出               │ 后台持续读输出、写日志        │
```

### 8.2 断线 / 重连

```
attach(client) ──WS──► daemon ──► ring buffer + live
SSH 断线        ──X──►  任务不受影响，输出继续写入日志
重新 attach     ──WS──►  hello → 回放 256 KiB → 实时
```

### 8.3 介入并退出

```
taskify attach 42
  → 客户端 raw mode；终端按键 → WS 二进制 → PTY
  → Ctrl-] 被客户端拦截：关闭 WS、恢复终端、打印 detached
  → daemon 收到 close：仅移除订阅者，不发送信号
```

### 8.4 停止

```
CLI: POST /signal {SIGTERM} 或 stop
daemon: kill(-pid, SIGTERM) → 5s 后 kill(-pid, SIGKILL)
        记录 exitCode/signal，状态 killed，广播 exit 帧
```

---

## 9. 安全模型

- **部署模型**：单用户、单主机、Tailscale/VPN。不做 TLS、多用户/租户、反向代理。
- **信任边界**：管理员 token 持有者 = 可在服务端用户权限下执行任意命令；网络侧由 Tailscale ACL + 主机防火墙限制。任务级 token 只授予「更新/读取自己」的最小权限。
- **默认最小暴露**：只绑回环；非回环必须显式 `--host`，推荐 `--host $(tailscale ip -4)`。
- **输入校验**：任务 ID 白名单 `^(?:\d+|t_[a-z0-9]{6})$`（数字 ID 与历史 `t_xxx`；防日志路径穿越，数字 ID 不是秘密，鉴权仍靠 token）；信号名白名单；`cols/rows/timeout` 范围限制；`state` 白名单正则；`message`/`data` 长度上限；状态更新速率限制；请求体 1 MiB 上限；并发任务数上限（默认 32，超限 429）。
- **不落敏感信息**：token 单独文件；任务 token 仅内存；env 值不持久化；错误与访问日志脱敏。
- **文件权限**：token、config 为 `0600`；state 目录 `0700`。
- **传输安全**：Tailscale/WireGuard 负责链路加密；不内置 TLS，不走反向代理。
- **未来**：token scope（只读/可执行）、每任务审计、以非当前用户身份运行任务（v2+）。

---

## 10. 代码结构

```
src/
├── index.ts                 # 入口：shebang、异常兜底、调用 CLI
├── cli/
│   ├── program.ts           # commander 注册、全局选项
│   ├── commands/            # run/list/attach/serve/... 每个命令一文件
│   ├── attach.ts            # raw mode、detach 键、resize、WS 生命周期
│   └── output.ts            # 表格 / JSON / 颜色 / 错误格式化
├── client/
│   ├── api.ts               # fetch 封装（超时、错误映射、units API）
│   └── config.ts            # 客户端配置与服务器解析
├── server/
│   ├── server.ts            # http(s) 路由、鉴权、优雅退出、SSE
│   ├── routes.ts            # /v1/* 处理器
│   ├── auth.ts              # 管理员 token / 任务级 token
│   ├── event-bus.ts         # 事件发布、订阅、回放环
│   ├── units.ts             # 服务端 ~/.taskify/units 解析与 API 数据
│   ├── fs.ts                # /v1/fs 目录浏览与一级目录创建（路径/名称校验）
│   ├── session-manager.ts   # 生命周期、并发、超时、状态更新、广播
│   ├── backends/
│   │   ├── types.ts         # Backend / TaskHandle 接口
│   │   ├── pty.ts           # node-pty 实现
│   │   └── pipe.ts          # child_process 降级
│   ├── buffer.ts            # 输出环形缓冲
│   ├── log-writer.ts        # 落盘 + 轮转 + 背压
│   └── store.ts             # state.json 原子读写与恢复
├── shared/
│   ├── types.ts             # Task/状态/事件/请求响应类型
│   ├── units.ts             # UnitManifest/Summary/Detail 类型
│   ├── protocol.ts          # 路由、错误码、事件类型、WS 帧类型
│   ├── errors.ts            # AppError / HTTP 映射
│   ├── paths.ts             # XDG 路径与默认值
│   ├── version.ts           # 版本号
│   └── id.ts                # 数字任务 ID 分配 / token 生成
tests/
├── unit/                    # store、buffer、config、参数校验
├── integration/             # 进程内 server + pipe backend + fetch/WS
└── e2e/                     # 构建后 dist 二进制黑盒
desktop/                     # Windows 客户端
├── src/                     # React UI、xterm.js、Tauri invoke 封装
├── src-tauri/src/lib.rs     # HTTP/SSE/WS 代理、Credential Manager、commands
├── src-tauri/tauri.conf.json
└── package.json
```

构建产物：`dist/index.js`（ESM、shebang、sourcemap），`node-pty` 作为 external 依赖随 npm 安装，其余依赖保持 external（由 npm 解析）。

---

## 11. 测试策略

| 层级 | 内容 | 说明 |
| --- | --- | --- |
| 单元 | Store 原子写/恢复、环形缓冲裁剪、ID、配置优先级、server unit 解析、参数校验 | 纯函数，快 |
| 集成 | 临时目录起进程内 server（pipe backend），用 `fetch` 走完整 API；`sh -c 'echo hi; exit 3'` 验证状态与退出码 | 不依赖 PTY |
| FS API | 临时目录验证目录列表、隐藏项、默认 home、创建一级目录、非法名称/相对路径/缺失目录、重名冲突、权限 403、500 项上限 | 管理员 token；无 PTY 依赖 |
| WS | 用 `ws` 客户端连 attach，验证 hello/回放/输入/关闭不杀任务 | pipe backend 即可 |
| Windows | `cd desktop && npm run build`，GitHub Actions 跑 Tauri/MSI/NSIS | Vite/TypeScript；Tauri 在 windows-latest 构建 |
| E2E | `npm run build` 后 spawn `node dist/index.js ...` 黑盒 | 覆盖 bin 与参数解析 |
| PTY | 能力探测：能 spawn `/bin/true` 才跑；否则 skip | 本沙箱会 skip，需在普通主机补一次手工验收 |

---

## 12. 里程碑

- **M1 骨架 + 事件**：入口/命令路由、配置、HTTP server、TaskStore、pipe backend、事件总线、SSE、任务自更新与任务 token、结果保留与 `ack` 签收、unit 模板、`run/ls/status/logs/update/events/watch/ack/rm/wait/down`、集成测试。（已实现）
- **M2 交互**：node-pty backend、WS attach、回放、resize、detach 键、`send/stop/kill`、多客户端、日志轮转。（attach/detach、回放、resize、read-only、多客户端已实现；Arch 真机完成 raw mode、Ctrl-]、sudo 交互验收）
- **M3 远程/客户端**：server 端 units API（已实现）、Tailscale 直连、Windows Tauri 客户端初版 + GitHub Actions 构建 workflow；明确不做 TLS/多用户/反向代理。
- **M4 加固**：超时、并发限制、错误码统一、e2e、PTY 真机验收；v2 再评估 supervisor 保活。

---

## 13. 待确认决策（已给推荐值）

1. **传输**：HTTP + WebSocket（推荐）；Tailscale 负责加密，不做 TLS。
2. **daemon 重启保活**：v1 不做，重启标记 `lost`（推荐）；v2 用 per-task supervisor。
3. **远程安全**：单用户 + token + Tailscale ACL；不做 TLS/多用户/反向代理。
4. **多客户端输入**：共享可写 + `--read-only`（推荐，tmux 风格）。
5. **Node 版本**：`>=22.18.0`（依赖下限）。若需支持 Node 20，需要降级 commander/tsup/vitest。
6. **包发布**：先本地 `npm link`，名称 `taskify`；发布时确认 npm 名称是否可用/加 scope。
7. **事件传输**：SSE（推荐，Last-Event-ID 语义与桌面端 HTTP 客户端最省事）；备选 WS 事件流。
8. **事件保留**：内存 2000 条 + `updatedSince` 增量对齐（推荐）；v2 增加 `events.ndjson` 持久回放与 webhook。
9. **任务 token 权限**：仅限自身 `state/logs/events`（推荐）；管理员才能跨任务操作。
10. **结果保留**：任务结束不自动删除，默认 `ls` 可见，`ack` 签收后清理（已实现）；未来 TTL 只作为显式配置。

---

## 附录 A：当前环境

- Node v26.15.0 / npm 12.2.3 / Arch Linux x86_64
- TypeScript 7.0.2、tsup 9.0.0、tsup 产物已可运行
- 依赖：commander 15.1.0、ws 8.23.2、@homebridge/node-pty-prebuilt-multiarch 0.15.0（预编译，加载正常）
- 测试：vitest 5.1.2，63 个用例通过（单元 + 进程内 API/WebSocket/FS 集成）
- 沙箱限制：`/dev/pts/ptmx` 不可用、无 `sudo`、无用户命名空间 → 无法在开发沙箱验证真实 PTY；集成测试走 pipe backend。系统服务环境（systemd，非沙箱）实测 `ptyAvailable=true`，PTY 后端可用。
- npm 全局缓存 `/home/zhann/.npm` 存在 root 归属文件导致 EACCES；项目内 `.npmrc` 已改用 `.npm-cache` 规避

## 附录 B：M1 实现状态

已实现并通过冒烟测试的命令：`serve`、`run`、`unit list|show`、`ls`、`status`、`logs`（含 `-f`）、`attach`、`send`、`update`、`events`、`watch`、`wait`、`stop`、`kill`、`ack`、`rm`、`token`、`config`、`doctor`、`down`、`version`。

已验证：

- 任务提交后立即返回，日志落盘、`wait` 透传退出码；
- 任务内通过注入的 `TASKIFY_*` + `taskify update` 自更新状态；
- 任务 token 只能访问自身（列表/其他任务返回 403）；
- SSE 实时事件、`Last-Event-ID` 回放、新连接缓冲回放；
- 已结束任务默认保留、`ls` 可见、`logs` 可查；`ack` 签收后任务与日志删除；运行中任务拒绝签收；
- attach WebSocket 回放、实时广播、二进制输入、resize、read-only、detach 不杀任务；
- attach raw mode、Ctrl-]、sudo 交互在 Arch 真机验收；
- `TASKIFY=<id>` 环境标记与 `TASKIFY_TASK_ID` 注入；
- `send --stdin` / `--wait-for` 与 pipe 换行修复；
- server 端 `~/.taskify/units` 解析、`GET /v1/units`、`GET /v1/units/:name`、`run --unit`/`unit list/show` 走 token API；`git-push-retry` 从 daemon 主机共享；
- stop 的 SIGTERM→SIGKILL 升级、timeout、rm、token --save、down。

待做：Windows Tauri 客户端 + GitHub Actions、`serve --daemon`、webhook/桌面通知 sink、真实 PTY 冒烟测试。
