import type { Task, TaskStatus } from '../shared/types';

let colorEnabled = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;

export function setColorEnabled(enabled: boolean): void {
  colorEnabled = enabled && !process.env.NO_COLOR;
}

function style(open: number, close = 39): (value: string) => string {
  return (value: string) => (colorEnabled ? `\x1b[${open}m${value}\x1b[${close}m` : value);
}

export const bold = style(1, 22);
export const dim = style(2, 22);
export const red = style(31);
export const green = style(32);
export const yellow = style(33);
export const cyan = style(36);
export const magenta = style(35);

export function statusText(status: TaskStatus): string {
  switch (status) {
    case 'running':
      return green(status);
    case 'exited':
      return green(status);
    case 'failed':
      return red(status);
    case 'killed':
      return yellow(status);
    case 'lost':
      return dim(status);
    default:
      return status;
  }
}

export function printJson(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

export function truncate(value: string, max: number): string {
  if (value.length <= max) return value;
  return `${value.slice(0, Math.max(0, max - 3))}...`;
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '-';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

export function formatAge(iso: string): string {
  const timestamp = Date.parse(iso);
  if (Number.isNaN(timestamp)) return '-';
  return formatDuration(Math.max(0, Date.now() - timestamp));
}

export function formatProgress(progress: number | null): string {
  return progress === null ? '-' : `${progress}%`;
}

export function printTable(headers: string[], rows: string[][]): void {
  const widths = headers.map((header, index) =>
    Math.max(header.length, ...rows.map((row) => (row[index] ?? '').length)),
  );

  const render = (cells: string[]): string =>
    cells
      .map((cell, index) => {
        const width = widths[index] ?? cell.length;
        return index === cells.length - 1 ? cell : cell.padEnd(width);
      })
      .join('  ');

  process.stdout.write(`${dim(render(headers))}\n`);
  for (const row of rows) {
    process.stdout.write(`${render(row)}\n`);
  }
}

export function printTasks(tasks: Task[]): void {
  const headers = ['ID', 'STATUS', 'STATE', 'AGE', 'NAME', 'COMMAND'];
  const rows = tasks.map((task) => [
    task.id,
    statusText(task.status),
    task.state ? truncate(task.state, 18) : '-',
    formatAge(task.createdAt),
    truncate(task.name, 28),
    truncate(task.command.join(' '), 60),
  ]);
  printTable(headers, rows);
}

export function printTask(task: Task): void {
  const rows: Array<[string, string]> = [
    ['id', task.id],
    ['name', task.name],
    ['status', statusText(task.status)],
    ['state', task.state ?? '-'],
    ['progress', formatProgress(task.progress)],
    ['message', task.message ?? '-'],
    ['command', task.command.join(' ')],
    ['cwd', task.cwd],
    ['mode', task.mode],
    ['pid', task.pid === null ? '-' : String(task.pid)],
    ['created', task.createdAt],
    ['started', task.startedAt ?? '-'],
    ['ended', task.endedAt ?? '-'],
    ['exit', task.exitCode === null ? '-' : String(task.exitCode)],
    ['signal', task.signal ?? '-'],
    ['timeout', task.timeoutMs > 0 ? formatDuration(task.timeoutMs) : '-'],
    ['revision', String(task.revision)],
    ['updated', task.updatedAt],
    ['log', task.logFile],
  ];

  const width = Math.max(...rows.map(([key]) => key.length));
  for (const [key, value] of rows) {
    process.stdout.write(`${bold(key.padEnd(width))}  ${value}\n`);
  }
}
