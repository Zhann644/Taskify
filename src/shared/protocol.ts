import type { TaskStatus } from './types';

/**
 * 新任务使用递增数字 ID（1、2、42），便于人工输入。
 * 旧版本生成的 t_xxxxxx ID 继续接受，保证历史任务仍可访问。
 */
export const TASK_ID_RE = /^(?:\d+|t_[a-z0-9]{6})$/;
export const STATE_RE = /^[a-z0-9][a-z0-9._:-]{0,63}$/;
export const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export const NAME_MAX_LENGTH = 80;
export const MESSAGE_MAX_LENGTH = 500;
export const DATA_MAX_BYTES = 8 * 1024;
export const INPUT_MAX_BYTES = 64 * 1024;
export const COMMAND_MAX_ARGS = 128;
export const ENV_MAX_ENTRIES = 128;
export const UPDATE_RATE_PER_SECOND = 20;

export const MIN_COLS = 20;
export const MAX_COLS = 500;
export const MIN_ROWS = 5;
export const MAX_ROWS = 200;
export const MAX_TIMEOUT_MS = 7 * 24 * 60 * 60 * 1000;
export const DEFAULT_COLS = 120;
export const DEFAULT_ROWS = 30;

export const ALLOWED_SIGNALS = [
  'SIGINT',
  'SIGTERM',
  'SIGHUP',
  'SIGQUIT',
  'SIGUSR1',
  'SIGUSR2',
  'SIGKILL',
] as const;

export type AllowedSignal = (typeof ALLOWED_SIGNALS)[number];

export function isAllowedSignal(value: string): value is AllowedSignal {
  return (ALLOWED_SIGNALS as readonly string[]).includes(value);
}

export const TERMINAL_STATUSES: readonly TaskStatus[] = ['exited', 'failed', 'killed', 'lost'];

export function isTerminalStatus(status: TaskStatus): boolean {
  return TERMINAL_STATUSES.includes(status);
}

export const SSE_HEARTBEAT_MS = 15_000;
export const EVENT_REPLAY_TYPES = [
  'server.ready',
  'server.stopping',
  'server.reset',
  'task.created',
  'task.started',
  'task.state_updated',
  'task.exited',
  'task.acknowledged',
  'task.removed',
] as const;
