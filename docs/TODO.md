# Taskify TODO / Roadmap

> 更新于 2026-12-12。设计与协议见 [DESIGN.md](./DESIGN.md)，使用说明见 [../README.md](../README.md)。

## 当前状态

- M1 已实现：daemon/CLI、PTY/pipe 会话、日志保留、数字任务 ID、`ack` 签收、任务自更新、SSE 事件与回放、任务 token、systemd reload。
- M2 attach/detach 已实现并完成 Arch 真机验收：WebSocket 回放/实时广播、二进制输入、resize、read-only、Ctrl-] detach、sudo 交互。
- send 完成：`--stdin`（密码不进 argv/history）、`--wait-for` + `--wait-timeout`（等提示再发送）、pipe/pty 换行区分。
- Unit 模板完成：`.taskify/units`、`run --unit`、`unit list/show`，本机 `git-push-retry`（安装于 `~/.taskify/units`，6h 超时、指数退避、状态上报）。
- 任务环境注入 `TASKIFY=<id>`（类似 `TMUX` 的标记）以及 `TASKIFY_TASK_ID/TOKEN/API_URL`。
- `taskifyd.service` 已改为 `After=network.target`，不再等待 `network-online.target`。
- 测试：47 个用例通过（单元 + 进程内 API/WebSocket 集成）。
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

### 3. 远程访问安全

- [ ] 内置 TLS（`--tls-cert/--tls-key`），或明确只支持 SSH 隧道/反向代理。
- [ ] token 轮换命令；记录 token 的创建时间/指纹（不记录明文）。
- [ ] 监听非回环地址时的安全提示与文档（当前 `0.0.0.0` 无 TLS 不要暴露公网）。
- [ ] 反向代理 SSE 配置示例（关闭缓冲、超时）。

## P1：值得排期

- [ ] **通知 sink**：Webhook（IM/机器人）和 DesktopBridge（Windows/macOS 托盘程序）消费 SSE 事件；任务失败/结束发通知。
- [ ] **签收前导出**：`taskify export <id> --dir ./out` 保存日志 + 元数据；`ack` 前可归档。
- [ ] **保留策略**：默认仍不自动删；提供显式 `ack --older-than 7d` / `prune`，以及 `state.json` 体积告警。
- [ ] **筛选与标签**：`--tag`、搜索、按项目/分组，任务多了以后便于定位。
- [ ] **编排能力**：队列、依赖（A 成功后再跑 B）、失败重试、定时/cron 任务。
- [ ] **产物收集**：任务产出文件登记、查看、下载。
- [ ] **CLI 体验**：shell completion（bash/zsh/fish）、`ls --format`、`--no-color` 一致性。
- [ ] **Windows/macOS**：ConPTY 验收；macOS launchd 模板；客户端事件订阅示例。
- [ ] **配置化限制**：并发数、日志上限、事件缓冲、状态更新速率改为配置项。

## P2：长期

- [ ] **daemon 重启保活**：per-task session supervisor，daemon 崩溃/升级后任务继续（v2）。
- [ ] **多用户/租户**：只读 token、任务归属、审计日志、配额。
- [ ] **可观测性**：`/v1/metrics`、结构化日志、任务耗时/失败率统计。
- [ ] **归档与检索**：已签收任务归档到按日文件，支持历史查询。
- [ ] **发布**：npm 包名/scope、版本策略、CHANGELOG、跨平台二进制/安装脚本。

## 已知问题 / 技术债

- [ ] 无内置 TLS；远程只能 SSH 隧道或自建反代。
- [ ] daemon 重启会终止运行中任务，之后标记 `lost`。
- [ ] 任务结果默认不自动清理（有意为之），长期运行需要 `ack`/`prune`。
- [ ] 日志轮转只保留一个 `.1` 备份。
- [ ] 数字 ID 可枚举；安全性依赖 token，不依赖 ID 随机性。
- [ ] 数字 ID 默认不复用（防止旧引用/事件混到新任务）；如确需回收 ID，需要显式设计。
- [ ] Windows / macOS 未做完整验收。
- [ ] 没有 shell completion。
- [ ] 单元测试覆盖 store/事件/配置/API，CLI 参数解析主要靠冒烟测试。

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
- [x] Unit 模板：`.taskify/units` 搜索/解析、`run --unit`、`unit list/show`、本机 `git-push-retry`（`~/.taskify/units`）。
- [x] pipe backend `send --enter` 使用 `\n`（pty 使用 `\r`），并加集成测试。
- [x] 客户端配置/多服务器、`doctor`、systemd `scripts/reload.sh`。
- [x] systemd unit 改为 `After=network.target`，移除 `network-online.target` 等待。
- [x] 47 个测试。

## 建议顺序

1. 通知 sink（SSE 已就绪，接桌面端/IM 很快）。
2. 签收前导出与显式 prune。
3. TLS / 远程访问加固。
4. PTY 冒烟测试、Windows/macOS 验收。
5. systemd 模板与 `serve --daemon`。
