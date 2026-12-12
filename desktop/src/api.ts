import { invoke } from '@tauri-apps/api/core';
import type {
  ConfigView,
  CreateTaskRequest,
  FsListing,
  LogChunk,
  ServerInfo,
  Task,
  UnitDetail,
  UnitSummary,
} from './types';

export const backend = {
  getConfig: () => invoke<ConfigView>('get_config'),
  saveConfig: (serverUrl: string, token: string | null) =>
    invoke<ConfigView>('save_config', { serverUrl, token }),
  clearConfig: () => invoke<void>('clear_config'),
  serverInfo: () => invoke<ServerInfo>('server_info'),

  listTasks: () => invoke<Task[]>('list_tasks'),
  createTask: (payload: CreateTaskRequest) => invoke<Task>('create_task', { payload }),
  getTask: (id: string) => invoke<Task>('get_task', { id }),
  taskLogs: (id: string, offset?: number, tail?: number) =>
    invoke<LogChunk>('task_logs', {
      id,
      offset: offset ?? null,
      tail: tail ?? null,
    }),
  ackTask: (id: string) => invoke<unknown>('ack_task', { id }),
  removeTask: (id: string) => invoke<unknown>('remove_task', { id }),
  stopTask: (id: string) => invoke<unknown>('stop_task', { id }),
  killTask: (id: string) => invoke<unknown>('kill_task', { id }),

  listUnits: () => invoke<UnitSummary[]>('list_units'),
  getUnit: (name: string) => invoke<UnitDetail>('get_unit', { name }),

  listDirectories: (path: string | null, hidden: boolean) =>
    invoke<FsListing>('list_directories', { path, hidden }),
  createDirectory: (parent: string, name: string) =>
    invoke<string>('create_directory', { parent, name }),

  startEvents: () => invoke<void>('start_events'),
  stopEvents: () => invoke<void>('stop_events'),

  attachOpen: (taskId: string, cols: number, rows: number, readOnly: boolean) =>
    invoke<void>('attach_open', { taskId, cols, rows, readOnly }),
  attachInput: (data: string) => invoke<void>('attach_input', { data }),
  attachResize: (cols: number, rows: number) =>
    invoke<void>('attach_resize', { cols, rows }),
  attachClose: () => invoke<void>('attach_close'),

  notify: (title: string, body: string) => invoke<void>('notify', { title, body }),
};

export function errorMessage(error: unknown): string {
  if (typeof error === 'string') return error;
  if (error instanceof Error) return error.message;
  return String(error);
}

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}
