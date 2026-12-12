export type TaskStatus = 'running' | 'exited' | 'failed' | 'killed' | 'lost';
export type TaskMode = 'pty' | 'pipe';
export type BackendPreference = 'auto' | TaskMode;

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
  state: string | null;
  message: string | null;
  progress: number | null;
  data: Record<string, unknown> | null;
  revision: number;
  updatedAt: string;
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

export interface FsEntry {
  name: string;
  path: string;
  hidden: boolean;
}

export interface FsListing {
  path: string;
  parent: string | null;
  home: string;
  entries: FsEntry[];
  truncated: boolean;
}

export interface UnitManifest {
  name?: string;
  description?: string;
  command?: string | string[];
  cwd?: string;
  env?: Record<string, string>;
  shell?: boolean;
  timeout?: string | number;
  cols?: number;
  rows?: number;
  backend?: BackendPreference;
  attach?: boolean;
}

export interface UnitSummary {
  key: string;
  name: string;
  description?: string;
  timeout?: string | number;
  source: string;
}

export interface UnitDetail {
  key: string;
  name: string;
  description?: string;
  source: string;
  manifest: UnitManifest;
  command: string[];
  cwd: string | null;
  shell: boolean;
  commandWasString: boolean;
  timeoutMs: number | null;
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

export interface ServerEvent {
  seq: number;
  type: string;
  at: string;
  taskId?: string;
  data: Record<string, unknown>;
}

export interface ConfigView {
  serverUrl: string | null;
  hasToken: boolean;
}

export interface LogChunk {
  text: string;
  offset: number;
  size: number;
}

export interface EventsStatus {
  status: 'connecting' | 'connected' | 'disconnected' | 'error';
  message: string | null;
}

export interface AttachEvent {
  kind: 'output' | 'message' | 'closed' | 'error';
  taskId: string;
  data?: string;
  message?: Record<string, unknown> | string;
  reason?: string | null;
}

export type NotificationScope = 'all' | 'subscribed';

export interface NotificationSettings {
  enabled: boolean;
  scope: NotificationScope;
  statuses: TaskStatus[];
}

export function isTerminalStatus(status: TaskStatus): boolean {
  return status !== 'running';
}
