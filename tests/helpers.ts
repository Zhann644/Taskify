import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Task } from '../src/shared/types';

export function makeTask(overrides: Partial<Task> = {}): Task {
  const now = new Date().toISOString();
  return {
    id: 't_abc123',
    name: 'test task',
    command: ['sh', '-c', 'true'],
    shell: false,
    cwd: '/tmp',
    status: 'running',
    mode: 'pipe',
    pid: null,
    cols: 80,
    rows: 24,
    createdAt: now,
    startedAt: now,
    endedAt: null,
    exitCode: null,
    signal: null,
    timeoutMs: 0,
    state: null,
    message: null,
    progress: null,
    data: null,
    revision: 0,
    updatedAt: now,
    logFile: 'logs/t_abc123.log',
    ...overrides,
  };
}

export function makeTempDir(): string {
  return mkdtempSync(join(tmpdir(), 'taskify-test-'));
}

export function removeTempDir(dir: string): void {
  rmSync(dir, { recursive: true, force: true });
}

export async function waitFor<T>(
  fn: () => Promise<T>,
  predicate: (value: T) => boolean,
  timeoutMs = 8000,
  intervalMs = 50,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (predicate(value)) return value;
    if (Date.now() >= deadline) throw new Error('waitFor timed out');
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}
