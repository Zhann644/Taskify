import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { ENV_KEY_RE, MAX_COLS, MAX_ROWS, MIN_COLS, MIN_ROWS } from '../shared/protocol';
import type { BackendPreference } from '../shared/types';
import { usageError } from './errors';

const UNIT_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const UNIT_FIELDS = new Set([
  'name',
  'description',
  'command',
  'cwd',
  'env',
  'shell',
  'timeout',
  'cols',
  'rows',
  'backend',
  'attach',
]);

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

export interface LoadedUnit {
  key: string;
  dir: string;
  file: string;
  manifest: UnitManifest;
  command: string[];
  commandWasString: boolean;
}

/**
 * 搜索顺序：TASKIFY_UNITS_DIR → 从 start 向上最近的 .taskify/units → ~/.taskify/units。
 * 名称冲突时先出现的目录优先。
 */
export function unitSearchDirs(start = process.cwd()): string[] {
  const dirs: string[] = [];
  const override = process.env.TASKIFY_UNITS_DIR;
  if (override && override.trim().length > 0) {
    dirs.push(resolve(override.trim()));
  }

  let current = resolve(start);
  for (;;) {
    const candidate = join(current, '.taskify', 'units');
    if (existsSync(candidate)) dirs.push(candidate);
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }

  const homeUnits = join(homedir(), '.taskify', 'units');
  if (existsSync(homeUnits)) dirs.push(homeUnits);

  return [...new Set(dirs)];
}

export function listUnits(start = process.cwd()): LoadedUnit[] {
  const found = new Map<string, LoadedUnit>();

  for (const dir of unitSearchDirs(start)) {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || !UNIT_NAME_RE.test(entry.name)) continue;
      if (found.has(entry.name)) continue;
      const unitDir = join(dir, entry.name);
      const file = join(unitDir, 'unit.json');
      if (!existsSync(file)) continue;
      found.set(entry.name, parseUnit(entry.name, unitDir, file));
    }
  }

  return [...found.values()].sort((a, b) => a.key.localeCompare(b.key));
}

export function loadUnit(name: string, start = process.cwd()): LoadedUnit {
  if (!UNIT_NAME_RE.test(name)) {
    usageError(`invalid unit name "${name}" (allowed: letters, digits, dot, underscore, dash)`);
  }

  const dirs = unitSearchDirs(start);
  for (const dir of dirs) {
    const unitDir = join(dir, name);
    const file = join(unitDir, 'unit.json');
    if (existsSync(file)) return parseUnit(name, unitDir, file);
  }

  const searched = dirs.length > 0 ? dirs.join(', ') : `${join(process.cwd(), '.taskify', 'units')}, ${join(homedir(), '.taskify', 'units')}`;
  usageError(`unit "${name}" not found; searched: ${searched}`);
}

/** 默认 cwd：manifest.cwd 相对 unit 目录解析；否则使用调用者 cwd。 */
export function resolveUnitCwd(unit: LoadedUnit, override?: string): string {
  if (override) return resolve(override);
  if (unit.manifest.cwd) return resolve(unit.dir, unit.manifest.cwd);
  return process.cwd();
}

function parseUnit(key: string, dir: string, file: string): LoadedUnit {
  let rawValue: unknown;
  try {
    rawValue = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    usageError(`failed to read unit ${key} at ${file}: ${error instanceof Error ? error.message : String(error)}`);
  }

  if (!rawValue || typeof rawValue !== 'object' || Array.isArray(rawValue)) {
    usageError(`unit ${key}: ${file} must contain a JSON object`);
  }

  const raw = rawValue as Record<string, unknown>;
  const unknown = Object.keys(raw).filter((field) => !UNIT_FIELDS.has(field));
  if (unknown.length > 0) {
    usageError(`unit ${key}: unknown field(s): ${unknown.join(', ')}`);
  }

  const manifest: UnitManifest = {};

  if (raw.name !== undefined) {
    if (typeof raw.name !== 'string' || raw.name.trim().length === 0 || raw.name.length > 80) {
      usageError(`unit ${key}: name must be a non-empty string of at most 80 characters`);
    }
    manifest.name = raw.name.trim();
  }

  if (raw.description !== undefined) {
    if (typeof raw.description !== 'string' || raw.description.length > 500) {
      usageError(`unit ${key}: description must be a string of at most 500 characters`);
    }
    manifest.description = raw.description;
  }

  if (raw.cwd !== undefined) {
    if (typeof raw.cwd !== 'string' || raw.cwd.length === 0) {
      usageError(`unit ${key}: cwd must be a non-empty string`);
    }
    manifest.cwd = raw.cwd;
  }

  if (raw.env !== undefined) {
    if (!raw.env || typeof raw.env !== 'object' || Array.isArray(raw.env)) {
      usageError(`unit ${key}: env must be an object`);
    }
    const env: Record<string, string> = {};
    for (const [name, value] of Object.entries(raw.env)) {
      if (!ENV_KEY_RE.test(name) || typeof value !== 'string') {
        usageError(`unit ${key}: invalid env entry ${name}`);
      }
      env[name] = value;
    }
    manifest.env = env;
  }

  if (raw.shell !== undefined) {
    if (typeof raw.shell !== 'boolean') usageError(`unit ${key}: shell must be a boolean`);
    manifest.shell = raw.shell;
  }

  if (raw.timeout !== undefined) {
    if (typeof raw.timeout === 'number') {
      if (!Number.isFinite(raw.timeout) || raw.timeout < 0) {
        usageError(`unit ${key}: timeout must be a non-negative number (ms) or duration string`);
      }
      manifest.timeout = raw.timeout;
    } else if (typeof raw.timeout === 'string' && raw.timeout.trim().length > 0) {
      manifest.timeout = raw.timeout.trim();
    } else {
      usageError(`unit ${key}: timeout must be a non-negative number (ms) or duration string`);
    }
  }

  if (raw.cols !== undefined) {
    if (!Number.isInteger(raw.cols) || (raw.cols as number) < MIN_COLS || (raw.cols as number) > MAX_COLS) {
      usageError(`unit ${key}: cols must be an integer between ${MIN_COLS} and ${MAX_COLS}`);
    }
    manifest.cols = raw.cols as number;
  }

  if (raw.rows !== undefined) {
    if (!Number.isInteger(raw.rows) || (raw.rows as number) < MIN_ROWS || (raw.rows as number) > MAX_ROWS) {
      usageError(`unit ${key}: rows must be an integer between ${MIN_ROWS} and ${MAX_ROWS}`);
    }
    manifest.rows = raw.rows as number;
  }

  if (raw.backend !== undefined) {
    if (raw.backend !== 'auto' && raw.backend !== 'pty' && raw.backend !== 'pipe') {
      usageError(`unit ${key}: backend must be auto, pty or pipe`);
    }
    manifest.backend = raw.backend;
  }

  if (raw.attach !== undefined) {
    if (typeof raw.attach !== 'boolean') usageError(`unit ${key}: attach must be a boolean`);
    manifest.attach = raw.attach;
  }

  let command: string[];
  let commandWasString = false;
  if (raw.command === undefined) {
    const script = join(dir, 'run.sh');
    if (!existsSync(script)) {
      usageError(`unit ${key}: command is required (or provide ${script})`);
    }
    command = [script];
  } else if (typeof raw.command === 'string') {
    if (raw.command.trim().length === 0) usageError(`unit ${key}: command must not be empty`);
    command = [raw.command];
    commandWasString = true;
  } else if (Array.isArray(raw.command)) {
    if (raw.command.length === 0 || raw.command.some((part) => typeof part !== 'string')) {
      usageError(`unit ${key}: command must be a non-empty string array`);
    }
    command = [...(raw.command as string[])];
  } else {
    usageError(`unit ${key}: command must be a string or string array`);
  }

  if (!commandWasString && command[0] && (command[0].startsWith('./') || command[0].startsWith('../'))) {
    command[0] = resolve(dir, command[0]);
  }

  manifest.command = raw.command as string | string[] | undefined;

  return {
    key,
    dir,
    file,
    manifest,
    command,
    commandWasString,
  };
}
