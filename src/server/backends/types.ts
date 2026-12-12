import type { TaskMode } from '../../shared/types';

export interface SpawnOptions {
  command: string[];
  shell: boolean;
  cwd: string;
  env: NodeJS.ProcessEnv;
  cols: number;
  rows: number;
}

export interface ExitInfo {
  exitCode: number | null;
  signal: string | null;
}

export interface BackendHandle {
  readonly pid: number | null;
  readonly mode: TaskMode;
  onData(callback: (chunk: Buffer) => void): void;
  onExit(callback: (info: ExitInfo) => void): void;
  onError(callback: (error: Error) => void): void;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  pause(): void;
  resume(): void;
  kill(signal: NodeJS.Signals): void;
}

export interface Backend {
  spawn(options: SpawnOptions): Promise<BackendHandle>;
}

export function shellForPlatform(): string {
  if (process.platform === 'win32') return process.env.COMSPEC ?? 'cmd.exe';
  return process.env.SHELL && process.env.SHELL.startsWith('/') ? process.env.SHELL : '/bin/sh';
}

export function shellArgs(command: string[]): string[] {
  if (process.platform === 'win32') return ['/d', '/s', '/c', command.join(' ')];
  return ['-c', command.join(' ')];
}
