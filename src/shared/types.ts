/** 任务生命周期状态，只由 daemon 维护。 */
export type TaskStatus = 'running' | 'exited' | 'failed' | 'killed' | 'lost';

/** 任务执行 backend：pty 有真实 TTY，pipe 为降级模式。 */
export type TaskMode = 'pty' | 'pipe';

export type BackendPreference = 'auto' | TaskMode;

/**
 * 任务自更新字段。`state` 是任务自定义阶段，与 daemon 维护的 `status` 分离。
 * 所有字段可选，但一次更新至少提供一个。
 */
export interface TaskStateUpdate {
  state?: string | null;
  message?: string | null;
  progress?: number | null;
  data?: Record<string, unknown> | null;
}

export interface Task {
  id: string;
  name: string;
  command: string[];
  shell: boolean;
  cwd: string;
  status: TaskStatus;
  mode: TaskMode;
  pid: number | null;
  cols: number;
  rows: number;
  createdAt: string;
  startedAt: string | null;
  endedAt: string | null;
  exitCode: number | null;
  signal: string | null;
  timeoutMs: number;
  /** 任务自定义阶段，例如 building / polling / waiting_input。 */
  state: string | null;
  message: string | null;
  progress: number | null;
  data: Record<string, unknown> | null;
  /** 每次任务字段变更自增，用于客户端排序与去重。 */
  revision: number;
  updatedAt: string;
  /** 相对 state 目录的日志路径。 */
  logFile: string;
}

export interface CreateTaskRequest {
  command: string | string[];
  shell?: boolean;
  cwd?: string;
  env?: Record<string, string>;
  name?: string;
  cols?: number;
  rows?: number;
  timeoutMs?: number;
  backend?: BackendPreference;
}

/** One directory in a remote filesystem listing. */
export interface FsEntry {
  name: string;
  path: string;
  hidden: boolean;
}

/** Token-protected directory listing used by the desktop directory picker. */
export interface FsListing {
  path: string;
  parent: string | null;
  home: string;
  entries: FsEntry[];
  truncated: boolean;
}

export interface ServerInfo {
  version: string;
  node: string;
  platform: string;
  uptimeSec: number;
  pid: number;
  instanceId: string;
  host: string;
  port: number;
  ptyAvailable: boolean;
  defaultBackend: BackendPreference;
  maxTasks: number;
  eventSeq: number;
  taskCounts: Record<TaskStatus, number>;
}

/** 事件负载定义：新增事件类型是向后兼容的改动。 */
export interface EventPayloads {
  'server.ready': { version: string; instanceId: string };
  'server.stopping': { instanceId: string };
  'server.reset': { reason: string; instanceId: string; currentSeq: number };
  'task.created': { task: Task };
  'task.started': { task: Task };
  'task.state_updated': {
    state: string | null;
    message: string | null;
    progress: number | null;
    data: Record<string, unknown> | null;
    revision: number;
    updatedAt: string;
  };
  'task.exited': {
    status: TaskStatus;
    exitCode: number | null;
    signal: string | null;
    endedAt: string;
  };
  'task.acknowledged': { id: string };
  'task.removed': { id: string };
}

export type TaskEventType = keyof EventPayloads;

export type ServerEvent = {
  [K in TaskEventType]: {
    seq: number;
    type: K;
    at: string;
    taskId?: string;
    data: EventPayloads[K];
  };
}[TaskEventType];

export type TaskEventOf<K extends TaskEventType> = Extract<ServerEvent, { type: K }>;

export interface EventFilter {
  taskId?: string;
  types?: Set<string>;
}
