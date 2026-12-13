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
- `logs --new` 完成：按 server/task 持久化读取 offset，只输出上次读取后的新增内容；首次建立基线，`ack`/`rm` 清理。
- Unit 完成并迁到 server：daemon 主机 `~/.taskify/units`、`GET /v1/units`、`GET /v1/units/:name`、CLI `unit list/show`/`run --unit` 走 token API；未填字段遵循普通 run 默认（cwd/name/timeout 不强制覆盖）。
- Windows 客户端：黑白灰任务列表 + 居中设置弹窗（约 560px、80vh、内部滚动、Esc/遮罩/焦点管理）、统一内联 SVG 图标、已完成任务只读输出、Unit 自定义 listbox、远端目录选择器（`/v1/fs`）、终端风格 CodeEditor、单实例、托盘/关闭到托盘、可选开机自启、静音系统通知（按状态/范围/单任务订阅）、自定义确认框；Actions run `48975624360` 成功，artifact 约 4.70 MB。
- Windows 交付包：MSI/NSIS 已生成；最新 MSI 在主机 `artifacts/` 下（本地忽略，不提交）。
- 任务环境注入 `TASKIFY=<id>`（类似 `TMUX` 的标记）以及 `TASKIFY_TASK_ID/TOKEN/API_URL`。
- `taskifyd.service` 已改为 `After=network.target`，不再等待 `network-online.target`。
- 测试：63 个用例通过（单元 + 进程内 API/WebSocket/FS 集成）。
- 运行环境：系统级 `taskifyd.service`（`User=zhann`，监听 `127.0.0.1:7420`），实测 `ptyAvailable=true`；**尚未改绑 Tailscale IP，Windows 客户端远程连接前必须处理**。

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

### 3. 远程访问 / 部署（Windows 前置）

- [x] 保留 token；不引入 TLS/反向代理/多用户。
- [ ] **当前 `taskifyd` 仍监听 `127.0.0.1:7420`，Windows 无法直连**；改绑 Tailscale IP（或防火墙限制的 0.0.0.0）并重启。
- [ ] 部署最新 server 代码（units 默认参数、`/v1/units`、`/v1/fs`），确认 `GET /v1/units` 和 `GET /v1/fs` 正常。
- [ ] 文档补充：`--host $(tailscale ip -4)`、只放行 tailscale0、Tailscale ACL 的最小示例。
- [ ] token 轮换命令；记录 token 的创建时间/指纹（不记录明文）。
- [ ] 远程客户端连接失败时的诊断提示（MagicDNS/IP、防火墙、token）。
- [ ] 从 Windows 用 `curl.exe` / 客户端连接 `/v1/info`、`/v1/units`、`/v1/fs` 验证。

## P1：Windows 客户端验收与收尾

- [x] Tauri 2 + React + Vite + xterm.js 脚手架。
- [x] Rust 侧 HTTP/SSE/WebSocket；token 存 Windows Credential Manager，不进前端。
- [x] 简化界面：黑白灰任务列表 + 设置；新建、attach、stop、ack、unit（在新建弹窗里）。
- [x] 设置改为居中弹窗；统一内联 SVG 图标；16px 自定义 radio/checkbox；重做应用与托盘图标。
- [x] 已完成任务「查看输出」：`task_logs` 读取最后 512 KiB，只读 xterm，可滚动/复制；不走 attach。
- [x] Unit 自定义 listbox（方向键/Enter/Esc、外部点击关闭、SVG 选中态）；远端目录选择器（`/v1/fs`、`/v1/fs/mkdir`、面包屑、上级、隐藏目录、新建文件夹）；终端风格 CodeEditor（Tab/Shift+Tab/Enter/Ctrl+Enter）。
- [x] 单实例保护：第二次启动只聚焦已有窗口并切到任务列表，不创建第二个托盘/SSE；`--hidden` 自启行为保持。
- [x] FS API 集成测试：目录列表、隐藏项、默认 home、创建目录、非法名称/路径、重名、权限、500 项上限。
- [x] 自定义签收/清空确认框，移除浏览器 `confirm`。
- [x] SSE 自动重连与 `Last-Event-ID`、轮询兜底。
- [x] 托盘：透明底黑图标、左键列表、右键列表/设置/开机自启/退出；关闭隐藏到托盘。
- [x] 可选开机自启（默认关闭），托盘菜单勾选；自启带 `--hidden`。
- [x] 开机自启改为直接写 HKCU Run（当前 exe + `--hidden`），失败显示错误；不再依赖 tauri-plugin-autostart。
- [x] 静音 Windows 系统通知 + 状态/范围/单任务订阅控制。
- [x] GitHub Actions `windows-latest` 构建 MSI/NSIS，artifact 上传通过（run `48975624360`）。
- [ ] **真机安装验收**（Windows 10/11，MSI 和 NSIS 至少各一台/一次）：
  - [ ] WebView2、安装/卸载、开始菜单和快捷方式正常。
  - [ ] Settings 弹窗：尺寸、Esc/遮罩关闭、焦点、radio/checkbox 不再巨大。
  - [ ] token 写入/读取 Windows Credential Manager 正常。
  - [ ] Tailscale URL 能连接 `/v1/info`，任务列表和 unit 加载正常。
  - [ ] attach 终端、resize、Ctrl-] 或关闭终端不杀任务。
  - [ ] 已结束/失败/终止/丢失任务打开「查看输出」，只读、可滚动复制、Esc 关闭。
  - [ ] Unit 列表用方向键/Enter/Esc 操作；目录选择器可进入/上级/显示隐藏/新建文件夹并回填 cwd；命令编辑器 Tab/Shift+Tab/Enter/Ctrl+Enter 正常。
  - [ ] 关闭窗口到托盘；托盘左键列表；右键设置/退出。
  - [ ] 安装后重复启动客户端，只出现一个托盘/窗口，第二次启动聚焦已有任务列表。
  - [ ] 开机自启默认关闭，勾选后重启仍保持；取消勾选能清除。
  - [ ] 注册表 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run\Taskify` 指向当前 exe + `--hidden`；Task Manager Startup apps 未被禁用。
  - [ ] 系统通知：无声音、AppUserModelID 归属正确、点击通知后的行为可接受。
  - [ ] 应用/托盘图标在浅色/深色任务栏下都可辨认。
- [ ] 自动更新（Tauri updater，需要签名和更新源）。
- [ ] 安装包代码签名，减少 SmartScreen 警告。
- [ ] unit 编辑 UI、任务搜索增强。
- [ ] 通知在 Windows 真机的 AUMID/静音行为验收；开发模式当前会回退到 PowerShell 身份。
- [x] **单实例保护**：第二次启动聚焦已有窗口，避免双托盘/重复通知（tauri-plugin-single-instance）。
- [ ] Windows DPI 125%/150% 下弹窗、任务行、图标对齐验收。
- [ ] 窗口大小/位置持久化（可选）。

## P2：值得排期

- [ ] **通知 sink（服务端）**：Webhook（IM/机器人）消费 SSE；桌面端静音 toast 已实现。
- [ ] **签收前导出**：`taskify export <id> --dir ./out` 保存日志 + 元数据；`ack` 前可归档。
- [ ] **保留策略**：默认仍不自动删；提供显式 `ack --older-than 7d` / `prune`，以及 `state.json` 体积告警。
- [ ] **筛选与标签**：`--tag`、搜索、按项目/分组，任务多了以后便于定位。
- [ ] **通知高级过滤**：按任务名/命令/自定义 state 过滤，而不只是状态。
- [ ] **编排能力**：队列、依赖（A 成功后再跑 B）、失败重试、定时/cron 任务。
- [ ] **产物收集**：任务产出文件登记、查看、下载。
- [ ] **CLI 体验**：shell completion（bash/zsh/fish）、`ls --format`、`--no-color` 一致性。
- [ ] **配置化限制**：并发数、日志上限、事件缓冲、状态更新速率改为配置项。
- [ ] **server 端 unit 写接口**：GUI 新建/编辑 unit；目前只支持 list/show。
- [ ] **CI 维护**：升级 GitHub Actions 版本，消除 Node.js 20 deprecated 警告。

## P3：长期

- [ ] **daemon 重启保活**：per-task session supervisor，daemon 崩溃/升级后任务继续（v2）。
- [ ] **可观测性**：`/v1/metrics`、结构化日志、任务耗时/失败率统计。
- [ ] **归档与检索**：已签收任务归档到按日文件，支持历史查询。
- [ ] **macOS 客户端**：复用 Tauri UI，单独验证托盘/通知/签名。
- [ ] **发布**：npm 包名/scope、版本策略、CHANGELOG、跨平台二进制/安装脚本。

## 已知问题 / 技术债

- [ ] `taskifyd` 仍监听 `127.0.0.1:7420`，Windows 远程连接前必须改绑 Tailscale IP 并重启部署最新 server。
- [ ] Windows 客户端安装包尚未完成真机验收；自动更新和代码签名未做。
- [ ] 开机自启已改为直接写 HKCU Run，但 Windows 真机重启验证、Startup Apps 禁用场景和注册表路径过期场景仍未验收。
- [ ] 通知 AUMID/静音只在开发逻辑上保证，需 Windows 安装版实测；开发模式会回退到 PowerShell 通知身份。
- [ ] 托盘图标是透明底黑色单尺寸，极端深色任务栏下对比度待真机确认。
- [ ] daemon 重启会终止运行中任务，之后标记 `lost`。
- [ ] 任务结果默认不自动清理（有意为之），长期运行需要 `ack`/`prune`。
- [ ] 日志轮转只保留一个 `.1` 备份。
- [ ] 数字 ID 可枚举；安全性依赖 token 与 Tailscale ACL，不依赖 ID 随机性。
- [ ] 数字 ID 默认不复用（防止旧引用/事件混到新任务）；如确需回收 ID，需要显式设计。
- [ ] 没有 shell completion。
- [ ] 单元测试覆盖 store/事件/配置/unit/API，CLI 参数解析主要靠冒烟测试；桌面端只有构建校验，没有 UI 自动化测试。
- [ ] GitHub Actions 仍有 Node.js 20 deprecated 警告（checkout/setup-node/upload-artifact）。

## 建议顺序

1. 部署 server：重启 `taskifyd` 获取最新 units/FS API，并改绑 Tailscale IP；从 Windows 验证 `/v1/info`、`/v1/units`、`/v1/fs`。
2. Windows 真机安装验收：MSI/NSIS、WebView2、token、attach、托盘、自启、通知 AUMID/静音、DPI、单实例。
3. 修复验收问题：托盘对比度、通知点击行为、焦点/缩放、安装/卸载、单实例。
4. 安装包签名 + Tauri 自动更新 + CI actions 升级。
5. server 端 unit 写接口、通知高级过滤、导出/prune/搜索。
6. PTY/systemd 模板等基础设施收尾。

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
- [x] `logs --new`：客户端 offset 持久化、只输出增量，首个调用建立基线。
- [x] Unit：server 端 `~/.taskify/units`、`GET /v1/units`、`GET /v1/units/:name`、CLI `unit list/show`/`run --unit` 走 token API；`git-push-retry` 共享给所有客户端。
- [x] Unit 未填字段遵循普通 run 默认：cwd/name/timeout 不强制覆盖。
- [x] Windows 客户端：简化列表/设置、设置弹窗、统一 SVG 图标、托盘、可选自启、静音通知订阅、自定义确认框、黑白灰重设计。
- [x] Windows Actions 构建与 MSI/NSIS artifact 验证（run `48975624360`）。
- [x] pipe backend `send --enter` 使用 `\n`（pty 使用 `\r`），并加集成测试。
- [x] 客户端配置/多服务器、`doctor`、systemd `scripts/reload.sh`。
- [x] systemd unit 改为 `After=network.target`，移除 `network-online.target` 等待。
- [x] 63 个测试。
