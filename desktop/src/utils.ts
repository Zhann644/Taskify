export function parseDuration(input: string): number | undefined {
  const value = input.trim();
  if (value.length === 0) return undefined;
  const match = /^(\d+(?:\.\d+)?)(ms|s|m|h|d)?$/.exec(value);
  if (!match) throw new Error(`invalid duration "${input}" (use 30s, 10m, 2h)`);
  const amount = Number(match[1]);
  const unit = match[2] ?? 'ms';
  const factor: Record<string, number> = {
    ms: 1,
    s: 1000,
    m: 60_000,
    h: 3_600_000,
    d: 86_400_000,
  };
  return Math.round(amount * (factor[unit] ?? 1));
}

export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || ms <= 0) return '-';
  if (ms < 1000) return `${ms}ms`;
  if (ms % 3_600_000 === 0) return `${ms / 3_600_000}h`;
  if (ms % 60_000 === 0) return `${ms / 60_000}m`;
  if (ms % 1000 === 0) return `${ms / 1000}s`;
  return `${Math.round(ms / 1000)}s`;
}

export function timeoutLabel(value: string | number | undefined): string {
  if (value === undefined) return '-';
  if (typeof value === 'number') return formatDuration(value);
  try {
    const parsed = parseDuration(value);
    return parsed !== undefined ? formatDuration(parsed) : value;
  } catch {
    return value;
  }
}

export function formatRelative(iso: string | null): string {
  if (!iso) return '-';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const seconds = Math.max(0, Math.round((Date.now() - date.getTime()) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h ago`;
  return date.toLocaleString();
}

export function formatDate(iso: string | null): string {
  if (!iso) return '-';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString();
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KiB', 'MiB', 'GiB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${unit === 0 || value >= 10 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

export function commandText(command: string[]): string {
  return command
    .map((part) => (/\s/.test(part) ? JSON.stringify(part) : part))
    .join(' ');
}

export function truncate(value: string, length: number): string {
  return value.length <= length ? value : `${value.slice(0, length - 1)}…`;
}

export function splitArgs(input: string): string[] {
  const args: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  let escaped = false;

  for (const char of input) {
    if (escaped) {
      current += char;
      escaped = false;
      continue;
    }
    if (char === '\\' && quote !== "'") {
      escaped = true;
      continue;
    }
    if (quote) {
      if (char === quote) quote = null;
      else current += char;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (/\s/.test(char)) {
      if (current.length > 0) {
        args.push(current);
        current = '';
      }
      continue;
    }
    current += char;
  }

  if (escaped) current += '\\';
  if (quote) throw new Error('unterminated quote in arguments');
  if (current.length > 0) args.push(current);
  return args;
}

export function statusLabel(status: string): string {
  switch (status) {
    case 'running':
      return 'RUNNING';
    case 'exited':
      return 'EXITED';
    case 'failed':
      return 'FAILED';
    case 'killed':
      return 'KILLED';
    case 'lost':
      return 'LOST';
    default:
      return status.toUpperCase();
  }
}

export function statusText(status: string): string {
  switch (status) {
    case 'running':
      return '运行中';
    case 'exited':
      return '已完成';
    case 'failed':
      return '失败';
    case 'killed':
      return '已终止';
    case 'lost':
      return '丢失';
    default:
      return status;
  }
}

export function statusClass(status: string): string {
  return `status status-${status}`;
}
