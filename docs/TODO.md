# Taskify TODO / Roadmap

> 更新于 2026-12-12。设计与协议见 [DESIGN.md](./DESIGN.md)，使用说明见 [../README.md](../README.md)。

## 部署模型

- 单用户、单主机：一台 Linux 主机跑一个 `taskifyd`，通过 Tailscale/VPN 访问。
- **保留 token**（防止跨站工具直接调用 API）。
- 明确不做：TLS、多用户/租户、反向代理；网络边界由 Tailscale ACL + 主机防火墙负责。
- units 放在 daemon 主机的 `~/.taskify/units`，CLI / Windows / macOS 客户端通过 token API 共享。

## 当前状态

- M1 已实现：daemon/CLI、PTY/pipe 会话、日志保留、数字任务 ID、`ack` 签收、任务自更新、SSE 事件与回放、任务 token、systemd reload。
- M2 attach/detach 已实现并完成 Arch 真机验收：WebSocket 回放/实时广播、二进制输入、resize、read-only、Ctrl-] detach、sudo 交互。
- send 完成：`--stdin`（密码不进 argv/history）、`--wait-for` + `--wait-timeout`（等提示再发送）、pipe/pty 换行区分。
- Unit 完成并迁到 server：daemon 主机 `~/.taskify/units`、`GET /v1/units`、`GET /v1/units/:name`、CLI `unit list/show`/`run --unit` 走 token API；未填字段遵循普通 run 默认（cwd/name/timeout 不强制覆盖）。
- Windows 客户端：黑白灰任务列表 + 居中设置弹窗（约 560px、80vh、内部滚动、Esc/遮罩/焦点管理）、统一内联 SVG 图标、托盘/关闭到托盘、可选开机自启、静音系统通知（按状态/范围/单任务订阅）、自定义确认框；Actions 构建通过。
- 任务环境注入 `TASKIFY=<id>`（类似 `TMUX` 的标记）以及 `TASKIFY_TASK_ID/TOKEN/API_URL`。
- `taskifyd.service` 已改为 `After=network.target`，不再等待 `network-online.target`。
- 测试：50 个用例通过（单元 + 进程内 API/WebSocket 集成）。
- 运行环境：系统级 `taskifyd.service`（`User=zhann`，监听 `127.0.0.1:7420`），实测 `ptyAvailable=true`。

## P0：下一步优先做

### 1. 真实 PTY 验收

- [x] attach raw mode、Ctrl-]、sudo 交互在 Arch 真机验收（用 `sudo -S pacman -Syu`）。
- [ ] resize、Ctrl-C、进程组终止在真实终端补验收。
- [ ] 确认 pipe backend 仅在 PTY 不可用时降级，且状态里 `mode` 可见。
- [ ] 补一个 PTY 冒烟测试（能力探测，不可用则 skip）。

### 2. systemd / 部署

- [x] 从 `taskifyd.service` 移除 `Wants=/After=network-online.target`，只保留 `After=network.target`。
- [ ] 仓库内提供 `deploy/taskifyd.service` 模板（system）和 `deploy/taskify.service`（user）模板。
- [ ] 文档补充 `loginctl enable-linger`、PATH、state 目录、升级/回滚流程。
- [ ] 可选：实现 `serve --daemon`（M3），不依赖 systemd 也能后台运行。

### 3. 远程访问（Tailscale）

- [x] 保留 token；不引入 TLS/反向代理/多用户。
- [ ] 文档补充：`--host $(tailscale ip -4)`、只放行 tailscale0、Tailscale ACL 的最小示例。
- [ ] token 轮换命令；记录 token 的创建时间/指纹（不记录明文）。
- [ ] 远程客户端连接失败时的诊断提示（MagicDNS/IP、防火墙、token）。

## P1：Windows 客户端（进行中）

- [x] Tauri 2 + React + Vite + xterm.js 脚手架。
- [x] Rust 侧 HTTP/SSE/WebSocket；token 存 Windows Credential Manager，不进前端。
- [x] 简化界面：黑白灰任务列表 + 设置；新建、attach、stop、ack、unit（在新建弹窗里）。
- [x] 界面重设计：设置改为居中弹窗（约 560px、80vh、内部滚动、Esc/遮罩/焦点管理）；统一内联 SVG 图标；16px 自定义 radio/checkbox；重做应用与托盘图标；`npm run icons` 生成资源。
- [x] 自定义签收/清空确认框，移除浏览器 `confirm`。
- [x] SSE 自动重连与 `Last-Event-ID`、轮询兜底。
- [x] 托盘：透明底黑图标、左键列表、右键列表/设置/开机自启/退出；关闭隐藏到托盘。
- [x] 可选开机自启（默认关闭），托盘菜单勾选；自启带 `--hidden`。
- [x] 静音 Windows 系统通知 + 状态/范围/单任务订阅控制。
- [x] GitHub Actions `windows-latest` 构建 MSI/NSIS，artifact 上传通过。
- [ ] 在 Windows 10/11 真机安装 MSI/NSIS，验证 WebView2、token、attach、Tailscale 连接、托盘和通知。
- [ ] 自动更新。
- [ ] unit 编辑 UI、任务搜索增强。
- [ ] 通知在 Windows 真机的 AppUserModelID 行为验收。

## P2：值得排期

- [ ] **通知 sink**：Webhook（IM/机器人）消费 SSE；桌面端用 Tauri toast。
- [ ] **签收前导出**：`taskify export <id> --dir ./out` 保存日志 + 元数据；`ack` 前可归档。
- [ ] **保留策略**：默认仍不自动删；提供显式 `ack --older-than 7d` / `prune`，以及 `state.json` 体积告警。
- [ ] **筛选与标签**：`--tag`、搜索、按项目/分组，任务多了以后便于定位。
- [ ] **编排能力**：队列、依赖（A 成功后再跑 B）、失败重试、定时/cron 任务。
- [ ] **产物收集**：任务产出文件登记、查看、下载。
- [ ] **CLI 体验**：shell completion（bash/zsh/fish）、`ls --format`、`--no-color` 一致性。
- [ ] **配置化限制**：并发数、日志上限、事件缓冲、状态更新速率改为配置项。
- [ ] **server 端 unit 写接口**：GUI 新建/编辑 unit；目前只支持 list/show。

## P3：长期

- [ ] **daemon 重启保活**：per-task session supervisor，daemon 崩溃/升级后任务继续（v2）。
- [ ] **可观测性**：`/v1/metrics`、结构化日志、任务耗时/失败率统计。
- [ ] **归档与检索**：已签收任务归档到按日文件，支持历史查询。
- [ ] **发布**：npm 包名/scope、版本策略、CHANGELOG、跨平台二进制/安装脚本。

## 已知问题 / 技术债

- [ ] daemon 重启会终止运行中任务，之后标记 `lost`。
- [ ] 任务结果默认不自动清理（有意为之），长期运行需要 `ack`/`prune`。
- [ ] 日志轮转只保留一个 `.1` 备份。
- [ ] 数字 ID 可枚举；安全性依赖 token 与 Tailscale ACL，不依赖 ID 随机性。
- [ ] 数字 ID 默认不复用（防止旧引用/事件混到新任务）；如确需回收 ID，需要显式设计。
- [ ] Windows 客户端安装包尚未完成真机验收；托盘/toast/自动更新未做。
- [ ] 没有 shell completion。
- [ ] 单元测试覆盖 store/事件/配置/unit/API，CLI 参数解析主要靠冒烟测试。

## 建议顺序

1. 验证 Windows Actions 构建，安装 MSI/NSIS 真机跑通。
2. Windows 托盘/toast/开机启动/自动重连。
3. server 端 unit 写接口（GUI 管理 unit）。
4. 导出、prune、搜索/标签。

## 已完成（M1 + M2 attach/send）

- [x] daemon + CLI + HTTP API。
- [x] PTY backend（预编译 node-pty）与 pipe 降级。
- [x] 任务生命周期、日志落盘、`logs -f`、`wait`、`stop/kill`、timeout。
- [x] 结果保留 + `ack` 签收（默认 `ls` 可见，签收删除记录与日志）。
- [x] 数字任务 ID（持久化 `nextId`，不复用；历史 `t_xxx` 兼容）。
- [x] `run` 单参数自动 shell、多参数 argv、`--shell`/`--argv`。
- [x] 任务自更新 `state/message/progress/data` + 任务级 token。
- [x] 注入 `TASKIFY=<id>` 标记（类似 `TMUX`）及 `TASKIFY_TASK_ID/TOKEN/API_URL`。
- [x] SSE 事件流、`Last-Event-ID` 回放、`events`、`watch`、`task.acknowledged`。
- [x] attach WebSocket：hello、环形缓冲回放、实时输出、二进制输入、resize、read-only、多客户端、Ctrl-] detach。
- [x] attach raw mode、Ctrl-]、sudo 交互在 Arch 真机验收。
- [x] send `--stdin`（密码不进 argv/history）、`--wait-for` + `--wait-timeout`、pty/pipe 换行区分。
- [x] Unit：server 端 `~/.taskify/units`、`GET /v1/units`、`GET /v1/units/:name`、CLI `unit list/show`/`run --unit` 走 token API；`git-push-retry` 共享给所有客户端。
- [x] Unit 未填字段遵循普通 run 默认：cwd/name/timeout 不强制覆盖。
- [x] Windows 客户端：简化列表/设置、托盘、可选自启、静音通知订阅、自定义确认框。
- [x] pipe backend `send --enter` 使用 `\n`（pty 使用 `\r`），并加集成测试。
- [x] 客户端配置/多服务器、`doctor`、systemd `scripts/reload.sh`。
- [x] systemd unit 改为 `After=network.target`，移除 `network-online.target` 等待。
- [x] 50 个测试。
