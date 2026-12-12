import { statSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { AppError, errorCodes } from '../shared/errors';
import { newSecret } from '../shared/id';
import {
  API_URL_ENV,
  LOG_MAX_BYTES,
  OUTPUT_RING_BYTES,
  TASK_ID_ENV,
  TASK_TOKEN_ENV,
  ensurePrivateDir,
  logsDir,
} from '../shared/paths';
import {
  DATA_MAX_BYTES,
  DEFAULT_COLS,
  DEFAULT_ROWS,
  ENV_KEY_RE,
  ENV_MAX_ENTRIES,
  INPUT_MAX_BYTES,
  MAX_COLS,
  MAX_ROWS,
  MAX_TIMEOUT_MS,
  MESSAGE_MAX_LENGTH,
  MIN_COLS,
  MIN_ROWS,
  NAME_MAX_LENGTH,
  STATE_RE,
  UPDATE_RATE_PER_SECOND,
  isAllowedSignal,
  isTerminalStatus,
  type AllowedSignal,
} from '../shared/protocol';
import type { BackendPreference, CreateTaskRequest, Task, TaskMode, TaskStateUpdate, TaskStatus } from '../shared/types';
import type { Auth } from './auth';
import type { BackendHandle, SpawnOptions } from './backends/types';
import { PipeBackend } from './backends/pipe';
import { PtyBackend } from './backends/pty';
import type { EventBus } from './event-bus';
import { LogWriter } from './log-writer';
import { RingBuffer } from './ring-buffer';
import type { Store } from './store';

export interface SessionManagerOptions {
  stateDir: string;
  store: Store;
  bus: EventBus;
  auth: Auth;
  ptyAvailable: boolean;
  defaultBackend: BackendPreference;
  maxTasks: number;
  logMaxBytes?: number;
  outputRingBytes?: number;
  apiUrl?: string;
  log?: (message: string) => void;
}

export interface ListTasksOptions {
  all?: boolean;
  status?: TaskStatus;
  updatedSince?: string;
}

interface Session {
  task: Task;
  handle: BackendHandle;
  ring: RingBuffer;
  log: LogWriter;
  token: string;
  timeoutTimer: NodeJS.Timeout | null;
  killTimer: NodeJS.Timeout | null;
  killRequested: boolean;
  removed: boolean;
  finished: boolean;
  updateTimes: number[];
  outputListeners: Set<(chunk: Buffer) => void>;
}

const KILL_ESCALATION_MS = 5000;
const ALL_STATUSES: readonly TaskStatus[] = ['running', 'exited', 'failed', 'killed', 'lost'];

export class SessionManager {
  private readonly sessions = new Map<string, Session>();
  private readonly stateDir: string;
  private readonly store: Store;
  private readonly bus: EventBus;
  private readonly auth: Auth;
  private readonly ptyAvailable: boolean;
  private readonly defaultBackend: BackendPreference;
  private readonly maxTasks: number;
  private readonly logMaxBytes: number;
  private readonly outputRingBytes: number;
  private readonly log: (message: string) => void;
  private apiUrl: string;
  private shuttingDown = false;

  constructor(options: SessionManagerOptions) {
    this.stateDir = options.stateDir;
    this.store = options.store;
    this.bus = options.bus;
    this.auth = options.auth;
    this.ptyAvailable = options.ptyAvailable;
    this.defaultBackend = options.defaultBackend;
    this.maxTasks = options.maxTasks;
    this.logMaxBytes = options.logMaxBytes ?? LOG_MAX_BYTES;
    this.outputRingBytes = options.outputRingBytes ?? OUTPUT_RING_BYTES;
    this.apiUrl = options.apiUrl ?? '';
    this.log = options.log ?? ((message) => console.error(message));
    ensurePrivateDir(logsDir(this.stateDir));
  }

  setApiUrl(url: string): void {
    this.apiUrl = url;
  }

  get ptyEnabled(): boolean {
    return this.ptyAvailable;
  }

  get defaultBackendPreference(): BackendPreference {
    return this.defaultBackend;
  }

  get taskCount(): number {
    return this.store.list().length;
  }

  get runningCount(): number {
    return this.sessions.size;
  }

  counts(): Record<TaskStatus, number> {
    const counts = this.store.counts();
    counts.running = this.sessions.size;
    return counts;
  }

  async create(request: CreateTaskRequest): Promise<Task> {
    if (this.shuttingDown) {
      throw new AppError(503, 'shutting_down', 'server is shutting down');
    }
    if (this.sessions.size >= this.maxTasks) {
      throw new AppError(429, errorCodes.tooManyRequests, `too many running tasks (max ${this.maxTasks})`);
    }

    const normalized = this.normalizeCreate(request);
    const id = this.store.allocateTaskId();
    const taskSecret = newSecret();
    const mode = await this.pickMode(normalized.backend);

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...normalized.env,
      // 类似 TMUX：存在即表示当前进程在 taskify 任务内，值就是任务 ID。
      TASKIFY: id,
      [TASK_ID_ENV]: id,
      [TASK_TOKEN_ENV]: taskSecret,
      [API_URL_ENV]: this.apiUrl,
    };

    const spawnOptions: SpawnOptions = {
      command: normalized.command,
      shell: normalized.shell,
      cwd: normalized.cwd,
      env,
      cols: normalized.cols,
      rows: normalized.rows,
    };

    let handle: BackendHandle;
    let actualMode = mode;
    try {
      handle = await this.spawnHandle(mode, spawnOptions);
    } catch (error) {
      if (normalized.backend === 'auto' && mode === 'pty') {
        this.log(`taskify: PTY spawn failed, falling back to pipe: ${errorMessage(error)}`);
        actualMode = 'pipe';
        handle = await this.spawnHandle('pipe', spawnOptions).catch((fallbackError) => {
          throw new AppError(500, 'spawn_failed', `failed to spawn task: ${errorMessage(fallbackError)}`);
        });
      } else {
        throw new AppError(500, 'spawn_failed', `failed to spawn task: ${errorMessage(error)}`);
      }
    }

    const now = new Date().toISOString();
    const task: Task = {
      id,
      name: normalized.name,
      command: normalized.command,
      shell: normalized.shell,
      cwd: normalized.cwd,
      status: 'running',
      mode: actualMode,
      pid: handle.pid,
      cols: normalized.cols,
      rows: normalized.rows,
      createdAt: now,
      startedAt: now,
      endedAt: null,
      exitCode: null,
      signal: null,
      timeoutMs: normalized.timeoutMs,
      state: null,
      message: null,
      progress: null,
      data: null,
      revision: 0,
      updatedAt: now,
      logFile: join('logs', `${id}.log`),
    };

    const session: Session = {
      task,
      handle,
      ring: new RingBuffer(this.outputRingBytes),
      log: new LogWriter(join(this.stateDir, task.logFile), this.logMaxBytes),
      token: taskSecret,
      timeoutTimer: null,
      killTimer: null,
      killRequested: false,
      removed: false,
      finished: false,
      updateTimes: [],
      outputListeners: new Set(),
    };

    this.sessions.set(id, session);
    this.store.upsert(task);
    this.auth.registerTaskToken(taskSecret, id);

    this.bus.publish('task.created', { task }, id);
    this.bus.publish('task.started', { task }, id);

    handle.onData((chunk) => {
      session.ring.push(chunk);
      session.log.write(chunk);
      for (const listener of session.outputListeners) {
        try {
          listener(chunk);
        } catch {
          // 订阅者（例如已断开的 attach 客户端）异常不能影响任务输出。
          session.outputListeners.delete(listener);
        }
      }
    });
    handle.onError((error) => {
      this.finalize(id, { exitCode: null, signal: null }, `spawn failed: ${error.message}`);
    });
    handle.onExit((info) => {
      this.finalize(id, info);
    });
    session.log.onBackpressure(
      () => handle.pause(),
      () => handle.resume(),
    );

    if (normalized.timeoutMs > 0) {
      session.timeoutTimer = setTimeout(() => {
        session.timeoutTimer = null;
        if (!session.finished) {
          session.task.message = `timed out after ${normalized.timeoutMs}ms`;
          this.requestStop(session);
        }
      }, normalized.timeoutMs);
      session.timeoutTimer.unref();
    }

    return task;
  }

  get(id: string): Task {
    const task = this.store.get(id);
    if (!task) throw new AppError(404, errorCodes.notFound, `task ${id} not found`);
    return task;
  }

  list(options: ListTasksOptions = {}): Task[] {
    if (options.status && !ALL_STATUSES.includes(options.status)) {
      throw new AppError(400, errorCodes.badRequest, `invalid status filter: ${options.status}`);
    }

    let tasks = this.store.list();
    if (options.status) {
      tasks = tasks.filter((task) => task.status === options.status);
    } else if (!options.all) {
      tasks = tasks.filter((task) => task.status === 'running');
    }

    if (options.updatedSince) {
      const since = Date.parse(options.updatedSince);
      if (Number.isNaN(since)) {
        throw new AppError(400, errorCodes.badRequest, 'updatedSince must be a valid ISO timestamp');
      }
      tasks = tasks.filter((task) => Date.parse(task.updatedAt) >= since);
    }

    return tasks;
  }

  updateState(id: string, update: TaskStateUpdate): Task {
    const task = this.get(id);
    const session = this.sessions.get(id);
    if (!session || session.finished) {
      throw new AppError(409, errorCodes.conflict, `task ${id} is ${task.status}, cannot update state`);
    }
    if (!update || typeof update !== 'object' || Array.isArray(update)) {
      throw new AppError(400, errorCodes.badRequest, 'state update must be a JSON object');
    }

    const hasState = update.state !== undefined;
    const hasMessage = update.message !== undefined;
    const hasProgress = update.progress !== undefined;
    const hasData = update.data !== undefined;
    if (!hasState && !hasMessage && !hasProgress && !hasData) {
      throw new AppError(400, errorCodes.badRequest, 'state update requires at least one field');
    }

    const now = Date.now();
    session.updateTimes = session.updateTimes.filter((time) => now - time < 1000);
    if (session.updateTimes.length >= UPDATE_RATE_PER_SECOND) {
      throw new AppError(429, errorCodes.tooManyRequests, 'state update rate limit exceeded');
    }
    session.updateTimes.push(now);

    if (hasState) task.state = validateState(update.state);
    if (hasMessage) task.message = validateMessage(update.message);
    if (hasProgress) task.progress = validateProgress(update.progress);
    if (hasData) task.data = validateData(update.data);

    task.revision += 1;
    task.updatedAt = new Date().toISOString();
    this.store.upsert(task);

    this.bus.publish(
      'task.state_updated',
      {
        state: task.state,
        message: task.message,
        progress: task.progress,
        data: task.data,
        revision: task.revision,
        updatedAt: task.updatedAt,
      },
      id,
    );

    return task;
  }

  /**
   * attach 输出流：在同一次同步调用里取环形缓冲快照并注册监听器，
   * 避免「快照之后、订阅之前」的输出丢失。
   */
  attachOutput(
    id: string,
    replayBytes: number,
    listener: (chunk: Buffer) => void,
  ): { task: Task; replay: Buffer; unsubscribe: () => void } {
    const session = this.requireRunningSession(id);
    const replay = session.ring.toBuffer(Math.max(0, replayBytes));
    session.outputListeners.add(listener);
    return {
      task: session.task,
      replay,
      unsubscribe: () => {
        session.outputListeners.delete(listener);
      },
    };
  }

  input(id: string, data: string, enter = false): number {
    const session = this.requireRunningSession(id);
    if (typeof data !== 'string') {
      throw new AppError(400, errorCodes.badRequest, 'data must be a string');
    }
    const alreadyTerminated = /[\r\n]$/.test(data);
    const terminator = session.task.mode === 'pty' ? '\r' : '\n';
    const payload = enter && !alreadyTerminated ? `${data}${terminator}` : data;
    const size = Buffer.byteLength(payload, 'utf8');
    if (size > INPUT_MAX_BYTES) {
      throw new AppError(400, errorCodes.badRequest, `input exceeds ${INPUT_MAX_BYTES} bytes`);
    }
    session.handle.write(payload);
    return size;
  }

  resize(id: string, cols: number, rows: number): void {
    const session = this.requireRunningSession(id);
    const nextCols = ensureInteger(cols, 'cols', MIN_COLS, MAX_COLS, session.task.cols);
    const nextRows = ensureInteger(rows, 'rows', MIN_ROWS, MAX_ROWS, session.task.rows);
    session.handle.resize(nextCols, nextRows);
    if (session.task.cols !== nextCols || session.task.rows !== nextRows) {
      session.task.cols = nextCols;
      session.task.rows = nextRows;
      session.task.revision += 1;
      session.task.updatedAt = new Date().toISOString();
      this.store.upsert(session.task);
    }
  }

  signal(id: string, signal: string, escalate = true): Task {
    if (!isAllowedSignal(signal)) {
      throw new AppError(400, errorCodes.badRequest, `unsupported signal: ${signal}`);
    }
    const session = this.requireRunningSession(id);
    if (signal === 'SIGTERM' && escalate) {
      this.requestStop(session);
    } else if (signal === 'SIGKILL') {
      this.requestKill(session);
    } else {
      session.handle.kill(signal as NodeJS.Signals);
    }
    return session.task;
  }

  stop(id: string): Task {
    return this.signal(id, 'SIGTERM', true);
  }

  kill(id: string): Task {
    return this.signal(id, 'SIGKILL', false);
  }

  /**
   * 签收：已结束任务的结果保留到用户显式签收；签收会删除任务记录与日志。
   * 运行中的任务必须先 stop/kill，避免误删还在产生的结果。
   */
  acknowledge(id: string): Task {
    const task = this.get(id);
    if (task.status === 'running' || this.sessions.has(id)) {
      throw new AppError(409, errorCodes.conflict, `task ${id} is still running; stop it before acknowledging`);
    }
    this.bus.publish('task.acknowledged', { id }, id);
    return this.remove(id, false);
  }

  remove(id: string, force = false): Task {
    const task = this.get(id);
    const session = this.sessions.get(id);

    if (session) {
      if (!force) {
        throw new AppError(409, errorCodes.conflict, `task ${id} is still running; stop it or use --force`);
      }
      session.removed = true;
      session.finished = true;
      this.clearTimers(session);
      this.auth.revokeTaskId(id);
      try {
        session.handle.kill('SIGKILL');
      } catch {
        // 忽略已退出的进程。
      }
      this.sessions.delete(id);
      void session.log.close();
    }

    this.store.remove(id);
    this.deleteLogFiles(task);
    this.bus.publish('task.removed', { id }, id);
    return task;
  }

  logPath(id: string): string {
    const task = this.get(id);
    return join(this.stateDir, task.logFile);
  }

  async shutdown(): Promise<void> {
    if (this.shuttingDown) return;
    this.shuttingDown = true;

    const sessions = [...this.sessions.values()];
    for (const session of sessions) {
      session.killRequested = true;
      try {
        session.handle.kill('SIGTERM');
      } catch {
        // 忽略。
      }
    }

    const deadline = Date.now() + KILL_ESCALATION_MS;
    while (this.sessions.size > 0 && Date.now() < deadline) {
      await delay(50);
    }
    for (const session of this.sessions.values()) {
      try {
        session.handle.kill('SIGKILL');
      } catch {
        // 忽略。
      }
    }
    if (this.sessions.size > 0) await delay(100);
    await Promise.allSettled(sessions.map((session) => session.log.close()));
    this.store.close();
  }

  private normalizeCreate(request: CreateTaskRequest): {
    command: string[];
    shell: boolean;
    cwd: string;
    env: Record<string, string>;
    name: string;
    cols: number;
    rows: number;
    timeoutMs: number;
    backend: BackendPreference;
  } {
    if (!request || typeof request !== 'object' || Array.isArray(request)) {
      throw new AppError(400, errorCodes.badRequest, 'request body must be a JSON object');
    }

    let command: string[];
    let shell = request.shell === true;
    if (Array.isArray(request.command)) {
      if (request.command.length === 0 || request.command.length > 128) {
        throw new AppError(400, errorCodes.badRequest, 'command must contain 1-128 arguments');
      }
      if (request.command.some((part) => typeof part !== 'string')) {
        throw new AppError(400, errorCodes.badRequest, 'every command argument must be a string');
      }
      command = [...request.command];
    } else if (typeof request.command === 'string') {
      if (request.command.trim().length === 0) {
        throw new AppError(400, errorCodes.badRequest, 'command must not be empty');
      }
      command = [request.command];
      shell = true;
    } else {
      throw new AppError(400, errorCodes.badRequest, 'command is required');
    }

    if (command.join(' ').length > 8192) {
      throw new AppError(400, errorCodes.badRequest, 'command is too long');
    }

    const cwd = resolve(request.cwd ?? process.cwd());
    let stat;
    try {
      stat = statSync(cwd);
    } catch {
      throw new AppError(400, errorCodes.badRequest, `cwd does not exist: ${cwd}`);
    }
    if (!stat.isDirectory()) {
      throw new AppError(400, errorCodes.badRequest, `cwd is not a directory: ${cwd}`);
    }

    const env: Record<string, string> = {};
    if (request.env !== undefined) {
      if (!request.env || typeof request.env !== 'object' || Array.isArray(request.env)) {
        throw new AppError(400, errorCodes.badRequest, 'env must be an object');
      }
      const entries = Object.entries(request.env);
      if (entries.length > ENV_MAX_ENTRIES) {
        throw new AppError(400, errorCodes.badRequest, `env has too many entries (max ${ENV_MAX_ENTRIES})`);
      }
      for (const [key, value] of entries) {
        if (!ENV_KEY_RE.test(key)) {
          throw new AppError(400, errorCodes.badRequest, `invalid env key: ${key}`);
        }
        if (typeof value !== 'string') {
          throw new AppError(400, errorCodes.badRequest, `env value for ${key} must be a string`);
        }
        env[key] = value;
      }
    }

    let name = request.name?.trim();
    if (name !== undefined && (name.length === 0 || name.length > NAME_MAX_LENGTH)) {
      throw new AppError(400, errorCodes.badRequest, `name must be 1-${NAME_MAX_LENGTH} characters`);
    }
    name ??= defaultTaskName(command);

    const cols = ensureInteger(request.cols, 'cols', MIN_COLS, MAX_COLS, DEFAULT_COLS);
    const rows = ensureInteger(request.rows, 'rows', MIN_ROWS, MAX_ROWS, DEFAULT_ROWS);
    const timeoutMs = ensureInteger(request.timeoutMs, 'timeoutMs', 0, MAX_TIMEOUT_MS, 0);

    const backend = request.backend ?? this.defaultBackend;
    if (backend !== 'auto' && backend !== 'pty' && backend !== 'pipe') {
      throw new AppError(400, errorCodes.badRequest, 'backend must be auto, pty or pipe');
    }

    return { command, shell, cwd, env, name, cols, rows, timeoutMs, backend };
  }

  private async pickMode(preference: BackendPreference): Promise<TaskMode> {
    if (preference === 'pipe') return 'pipe';
    if (preference === 'pty') {
      if (!this.ptyAvailable) {
        throw new AppError(409, 'pty_unavailable', 'PTY is not available on this host; use --backend pipe');
      }
      return 'pty';
    }
    return this.ptyAvailable ? 'pty' : 'pipe';
  }

  private spawnHandle(mode: TaskMode, options: SpawnOptions): Promise<BackendHandle> {
    return mode === 'pty' ? new PtyBackend().spawn(options) : new PipeBackend().spawn(options);
  }

  private requireRunningSession(id: string): Session {
    const task = this.get(id);
    const session = this.sessions.get(id);
    if (!session || session.finished || isTerminalStatus(task.status)) {
      throw new AppError(409, errorCodes.conflict, `task ${id} is ${task.status}, expected running`);
    }
    return session;
  }

  private requestStop(session: Session): void {
    session.killRequested = true;
    if (session.timeoutTimer) {
      clearTimeout(session.timeoutTimer);
      session.timeoutTimer = null;
    }
    try {
      session.handle.kill('SIGTERM');
    } catch {
      // 忽略已退出的进程。
    }
    if (!session.killTimer) {
      session.killTimer = setTimeout(() => {
        session.killTimer = null;
        if (!session.finished) {
          try {
            session.handle.kill('SIGKILL');
          } catch {
            // 忽略。
          }
        }
      }, KILL_ESCALATION_MS);
      session.killTimer.unref();
    }
  }

  private requestKill(session: Session): void {
    session.killRequested = true;
    if (session.killTimer) {
      clearTimeout(session.killTimer);
      session.killTimer = null;
    }
    try {
      session.handle.kill('SIGKILL');
    } catch {
      // 忽略已退出的进程。
    }
  }

  private finalize(id: string, info: { exitCode: number | null; signal: string | null }, errorMessage?: string): void {
    const session = this.sessions.get(id);
    if (!session || session.finished) return;

    session.finished = true;
    this.clearTimers(session);
    this.auth.revokeTaskId(id);
    this.sessions.delete(id);

    const task = session.task;
    const now = new Date().toISOString();
    task.endedAt = now;
    task.exitCode = info.exitCode;
    task.signal = info.signal;
    if (errorMessage) task.message = errorMessage;
    task.status = session.killRequested ? 'killed' : info.exitCode === 0 ? 'exited' : 'failed';
    task.revision += 1;
    task.updatedAt = now;

    if (!session.removed) {
      this.store.upsert(task);
    }

    void session.log.close();

    if (!session.removed) {
      this.bus.publish(
        'task.exited',
        {
          status: task.status,
          exitCode: task.exitCode,
          signal: task.signal,
          endedAt: task.endedAt ?? now,
        },
        id,
      );
    }
  }

  private clearTimers(session: Session): void {
    if (session.timeoutTimer) {
      clearTimeout(session.timeoutTimer);
      session.timeoutTimer = null;
    }
    if (session.killTimer) {
      clearTimeout(session.killTimer);
      session.killTimer = null;
    }
  }

  private deleteLogFiles(task: Task): void {
    for (const file of [join(this.stateDir, task.logFile), `${join(this.stateDir, task.logFile)}.1`]) {
      try {
        unlinkSync(file);
      } catch {
        // 文件可能不存在。
      }
    }
  }
}

function defaultTaskName(command: string[]): string {
  const joined = command.join(' ').replace(/\s+/g, ' ').trim();
  return joined.length <= NAME_MAX_LENGTH ? joined : `${joined.slice(0, NAME_MAX_LENGTH - 3)}...`;
}

function ensureInteger(value: unknown, name: string, min: number, max: number, fallback: number): number {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new AppError(400, errorCodes.badRequest, `${name} must be an integer between ${min} and ${max}`);
  }
  return value;
}

function validateState(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== 'string' || !STATE_RE.test(value)) {
    throw new AppError(400, errorCodes.badRequest, 'state must match ^[a-z0-9][a-z0-9._:-]{0,63}$');
  }
  return value;
}

function validateMessage(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== 'string' || value.length > MESSAGE_MAX_LENGTH) {
    throw new AppError(400, errorCodes.badRequest, `message must be a string of at most ${MESSAGE_MAX_LENGTH} characters`);
  }
  return value;
}

function validateProgress(value: unknown): number | null {
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100) {
    throw new AppError(400, errorCodes.badRequest, 'progress must be a number between 0 and 100');
  }
  return value;
}

function validateData(value: unknown): Record<string, unknown> | null {
  if (value === null) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new AppError(400, errorCodes.badRequest, 'data must be a JSON object');
  }

  let serialized: string;
  try {
    serialized = JSON.stringify(value);
  } catch {
    throw new AppError(400, errorCodes.badRequest, 'data must be JSON-serializable');
  }
  if (Buffer.byteLength(serialized, 'utf8') > DATA_MAX_BYTES) {
    throw new AppError(400, errorCodes.badRequest, `data exceeds ${DATA_MAX_BYTES} bytes`);
  }
  return value as Record<string, unknown>;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}
