import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const DEFAULT_HOST = '127.0.0.1';
export const DEFAULT_PORT = 7420;
export const MAX_BODY_BYTES = 1024 * 1024;
export const MAX_CONCURRENT_TASKS = 32;
export const EVENT_RING_SIZE = 2000;
export const OUTPUT_RING_BYTES = 256 * 1024;
export const LOG_MAX_BYTES = 10 * 1024 * 1024;
export const TASK_TOKEN_ENV = 'TASKIFY_TASK_TOKEN';
export const TASK_ID_ENV = 'TASKIFY_TASK_ID';
export const API_URL_ENV = 'TASKIFY_API_URL';

function xdg(envValue: string | undefined, fallback: string): string {
  return envValue && envValue.length > 0 ? envValue : fallback;
}

export function stateDir(): string {
  return process.env.TASKIFY_STATE_DIR ?? join(xdg(process.env.XDG_STATE_HOME, join(homedir(), '.local', 'state')), 'taskify');
}

export function configFile(): string {
  return join(xdg(process.env.XDG_CONFIG_HOME, join(homedir(), '.config')), 'taskify', 'config.json');
}

export function tokenFile(dir = stateDir()): string {
  return join(dir, 'token');
}

export function logsDir(dir = stateDir()): string {
  return join(dir, 'logs');
}

export function serverPidFile(dir = stateDir()): string {
  return join(dir, 'server.pid');
}

export function serverLogFile(dir = stateDir()): string {
  return join(dir, 'server.log');
}

export function ensurePrivateDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
}
