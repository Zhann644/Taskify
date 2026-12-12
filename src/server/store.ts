import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isTerminalStatus, TASK_ID_RE, TERMINAL_STATUSES } from '../shared/protocol';
import type { Task, TaskStatus } from '../shared/types';
import { ensurePrivateDir } from '../shared/paths';

interface PersistedState {
  schemaVersion: 1;
  nextId?: number;
  tasks: Task[];
}

const SCHEMA_VERSION = 1;
const SAVE_DEBOUNCE_MS = 200;

/**
 * state.json 原子读写。写操作防抖合并；flush/close 时同步落盘。
 */
export class Store {
  private readonly file: string;
  private readonly tasks = new Map<string, Task>();
  private timer: NodeJS.Timeout | null = null;
  private closed = false;
  private nextId = 1;

  constructor(private readonly dir: string) {
    ensurePrivateDir(dir);
    this.file = join(dir, 'state.json');
  }

  load(): void {
    if (!existsSync(this.file)) return;

    let parsed: PersistedState;
    try {
      parsed = JSON.parse(readFileSync(this.file, 'utf8')) as PersistedState;
    } catch (error) {
      this.quarantine(parsedErrorMessage(error));
      return;
    }

    if (parsed.schemaVersion !== SCHEMA_VERSION) {
      throw new Error(`unsupported state.json schemaVersion: ${String(parsed.schemaVersion)}`);
    }

    this.nextId =
      typeof parsed.nextId === 'number' && Number.isSafeInteger(parsed.nextId) && parsed.nextId > 0
        ? parsed.nextId
        : 1;
    if (!Array.isArray(parsed.tasks)) return;

    const now = new Date().toISOString();
    for (const task of parsed.tasks) {
      if (!task || typeof task.id !== 'string' || !TASK_ID_RE.test(task.id)) continue;

      // 新 ID 是递增数字；从已有任务里兜底恢复计数器，兼容没有 nextId 的旧 state。
      if (/^\d+$/.test(task.id)) {
        const numeric = Number(task.id);
        if (Number.isSafeInteger(numeric) && numeric >= this.nextId) {
          this.nextId = numeric + 1;
        }
      }

      if (task.status === 'running') {
        // 进程内的 PTY/pipe 已随上个 daemon 退出，只能标记丢失。
        task.status = 'lost';
        task.endedAt = now;
        task.updatedAt = now;
        task.revision = (task.revision ?? 0) + 1;
      }
      if (!isTerminalStatus(task.status)) {
        task.status = 'failed';
      }
      task.state = task.state ?? null;
      task.message = task.message ?? null;
      task.progress = task.progress ?? null;
      task.data = task.data ?? null;
      task.revision = task.revision ?? 0;
      task.updatedAt = task.updatedAt ?? task.createdAt;
      this.tasks.set(task.id, task);
    }

    if (this.tasks.size > 0) this.scheduleSave();
  }

  get(id: string): Task | undefined {
    return this.tasks.get(id);
  }

  list(): Task[] {
    return [...this.tasks.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  upsert(task: Task): void {
    this.tasks.set(task.id, task);
    this.scheduleSave();
  }

  remove(id: string): boolean {
    const existed = this.tasks.delete(id);
    if (existed) this.scheduleSave();
    return existed;
  }

  /** 分配下一个数字任务 ID；计数器持久化，删除旧任务不会导致复用。 */
  allocateTaskId(): string {
    const id = String(this.nextId);
    this.nextId += 1;
    this.scheduleSave();
    return id;
  }

  counts(): Record<TaskStatus, number> {
    const counts: Record<TaskStatus, number> = {
      running: 0,
      exited: 0,
      failed: 0,
      killed: 0,
      lost: 0,
    };
    for (const task of this.tasks.values()) counts[task.status] += 1;
    return counts;
  }

  countByStatus(status: TaskStatus): number {
    return this.counts()[status];
  }

  flush(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.closed) return;
    const state: PersistedState = { schemaVersion: SCHEMA_VERSION, nextId: this.nextId, tasks: this.list() };
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
    renameSync(tmp, this.file);
  }

  close(): void {
    if (this.closed) return;
    this.flush();
    this.closed = true;
  }

  get filePath(): string {
    return this.file;
  }

  private scheduleSave(): void {
    if (this.closed || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      try {
        this.flush();
      } catch (error) {
        console.error(`taskify: failed to persist state: ${parsedErrorMessage(error)}`);
      }
    }, SAVE_DEBOUNCE_MS);
    this.timer.unref();
  }

  private quarantine(reason: string): void {
    const target = `${this.file}.corrupt-${Date.now()}`;
    try {
      renameSync(this.file, target);
      console.error(`taskify: state.json is unreadable (${reason}); moved to ${target}`);
    } catch (error) {
      console.error(`taskify: state.json is unreadable (${reason}): ${parsedErrorMessage(error)}`);
    }
  }
}

export function parsedErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export { TERMINAL_STATUSES };
