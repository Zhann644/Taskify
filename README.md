# taskify

远程任务托管 CLI：把长时间运行的命令交给常驻服务持有的会话，不占用当前控制台；SSH 断线不中断，任务运行中可以上报状态，客户端可以订阅状态变更。

当前进度：M1 已实现（HTTP API、SSE 事件、任务自更新、pipe backend、CLI 全套基础命令）。`attach` 交互接管与真实 PTY 验收在 M2。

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
node dist/index.js logs t_7k2m9x -f
node dist/index.js status t_7k2m9x
node dist/index.js wait t_7k2m9x       # 退出码透传任务退出码
node dist/index.js stop t_7k2m9x
```

安装成全局命令后可直接用 `taskify`：

```bash
npm link
taskify --help
```

## 任务自更新 + 事件订阅

任务进程会收到三个环境变量：

- `TASKIFY_TASK_ID`
- `TASKIFY_TASK_TOKEN`（只能更新/读取自己的任务）
- `TASKIFY_API_URL`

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
taskify update t_7k2m9x --state waiting_input --message "等待确认"
```

订阅事件（SSE，支持断线重连与 `Last-Event-ID` 回放）：

```bash
taskify events                     # 所有事件
taskify events --task t_7k2m9x     # 单任务
taskify events --types task.state_updated,task.exited --json
taskify watch t_7k2m9x             # 跟踪到任务结束
```

事件信封包含 `seq/type/at/taskId/data`；未来的 Windows/macOS 客户端可以直接消费这个流发通知。

## 远程使用

```bash
# 服务端监听公网/内网地址（建议配合 TLS 或 SSH 隧道）
taskify serve --host 0.0.0.0 --port 7420

# 客户端配置多个环境
taskify config set servers.prod.url http://server:7420
taskify config set servers.prod.token <token>
taskify config set defaultServer prod

taskify --server prod ls
```

更安全的方式是 SSH 隧道：

```bash
ssh -N -L 127.0.0.1:7420:127.0.0.1:7420 server
taskify --server local ...
```

## 命令

```
serve           启动 daemon
run             提交任务（默认后台）
ls / status     列表 / 详情
logs            日志，-f 跟随
update          更新任务状态
events / watch  订阅事件 / 跟踪单任务
wait            等待并按任务退出码退出
stop / kill     优雅停止 / 强杀
rm              删除任务与日志
send            向 stdin 写输入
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

当前测试：32 个用例，覆盖事件总线、存储恢复、环形缓冲、鉴权、客户端配置，以及进程内 HTTP/SSE 集成。

开发沙箱内 `/dev/pts` 权限受限，无法创建真实 PTY；集成测试与冒烟测试走 pipe backend，真实交互需在普通 Linux 主机验收。

## 设计

架构、协议、状态模型、安全与里程碑见 [DESIGN.md](./DESIGN.md)。
