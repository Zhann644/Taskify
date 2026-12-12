import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { AppError, errorCodes } from '../shared/errors';
import { ENV_KEY_RE, MAX_COLS, MAX_ROWS, MAX_TIMEOUT_MS, MIN_COLS, MIN_ROWS } from '../shared/protocol';
import type { BackendPreference } from '../shared/types';
import type { UnitDetail, UnitManifest, UnitSummary } from '../shared/units';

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

interface LoadedUnit {
  key: string;
  dir: string;
  file: string;
  manifest: UnitManifest;
  command: string[];
  commandWasString: boolean;
  cwd: string | null;
  shell: boolean;
  timeoutMs: number | null;
}

/**
 * 服务端 unit 仓库：读取 daemon 主机的 ~/.taskify/units（或 TASKIFY_UNITS_DIR）。
 * unit 脚本、cwd 都在 server 上，所有客户端通过 token 保护的 API 共享。
 */
export class UnitStore {
  private readonly root: string;

  constructor(dir: string) {
    this.root = resolve(dir);
  }

  get unitsDir(): string {
    return this.root;
  }

  list(): UnitSummary[] {
    if (!existsSync(this.root)) return [];

    let entries;
    try {
      entries = readdirSync(this.root, { withFileTypes: true });
    } catch {
      return [];
    }

    const units: UnitSummary[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !UNIT_NAME_RE.test(entry.name)) continue;
      const file = join(this.root, entry.name, 'unit.json');
      if (!existsSync(file)) continue;
      units.push(toSummary(this.parse(entry.name, join(this.root, entry.name), file)));
    }
    return units.sort((a, b) => a.key.localeCompare(b.key));
  }

  get(name: string): UnitDetail {
    if (!UNIT_NAME_RE.test(name)) {
      throw new AppError(404, errorCodes.notFound, `unit "${name}" not found`);
    }
    const dir = join(this.root, name);
    const file = join(dir, 'unit.json');
    if (!existsSync(file)) {
      throw new AppError(404, errorCodes.notFound, `unit "${name}" not found in ${this.root}`);
    }
    return toDetail(this.parse(name, dir, file));
  }

  private parse(key: string, dir: string, file: string): LoadedUnit {
    let rawValue: unknown;
    try {
      rawValue = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      throw invalidUnit(key, `failed to read ${file}: ${error instanceof Error ? error.message : String(error)}`);
    }

    if (!rawValue || typeof rawValue !== 'object' || Array.isArray(rawValue)) {
      throw invalidUnit(key, `${file} must contain a JSON object`);
    }

    const raw = rawValue as Record<string, unknown>;
    const unknown = Object.keys(raw).filter((field) => !UNIT_FIELDS.has(field));
    if (unknown.length > 0) {
      throw invalidUnit(key, `unknown field(s): ${unknown.join(', ')}`);
    }

    const manifest: UnitManifest = {};

    if (raw.name !== undefined) {
      if (typeof raw.name !== 'string' || raw.name.trim().length === 0 || raw.name.length > 80) {
        throw invalidUnit(key, 'name must be a non-empty string of at most 80 characters');
      }
      manifest.name = raw.name.trim();
    }

    if (raw.description !== undefined) {
      if (typeof raw.description !== 'string' || raw.description.length > 500) {
        throw invalidUnit(key, 'description must be a string of at most 500 characters');
      }
      manifest.description = raw.description;
    }

    if (raw.cwd !== undefined) {
      if (typeof raw.cwd !== 'string' || raw.cwd.length === 0) {
        throw invalidUnit(key, 'cwd must be a non-empty string');
      }
      manifest.cwd = raw.cwd;
    }

    if (raw.env !== undefined) {
      if (!raw.env || typeof raw.env !== 'object' || Array.isArray(raw.env)) {
        throw invalidUnit(key, 'env must be an object');
      }
      const env: Record<string, string> = {};
      for (const [name, value] of Object.entries(raw.env)) {
        if (!ENV_KEY_RE.test(name) || typeof value !== 'string') {
          throw invalidUnit(key, `invalid env entry ${name}`);
        }
        env[name] = value;
      }
      manifest.env = env;
    }

    if (raw.shell !== undefined) {
      if (typeof raw.shell !== 'boolean') throw invalidUnit(key, 'shell must be a boolean');
      manifest.shell = raw.shell;
    }

    if (raw.cols !== undefined) {
      if (!Number.isInteger(raw.cols) || (raw.cols as number) < MIN_COLS || (raw.cols as number) > MAX_COLS) {
        throw invalidUnit(key, `cols must be an integer between ${MIN_COLS} and ${MAX_COLS}`);
      }
      manifest.cols = raw.cols as number;
    }

    if (raw.rows !== undefined) {
      if (!Number.isInteger(raw.rows) || (raw.rows as number) < MIN_ROWS || (raw.rows as number) > MAX_ROWS) {
        throw invalidUnit(key, `rows must be an integer between ${MIN_ROWS} and ${MAX_ROWS}`);
      }
      manifest.rows = raw.rows as number;
    }

    if (raw.backend !== undefined) {
      if (raw.backend !== 'auto' && raw.backend !== 'pty' && raw.backend !== 'pipe') {
        throw invalidUnit(key, 'backend must be auto, pty or pipe');
      }
      manifest.backend = raw.backend as BackendPreference;
    }

    if (raw.attach !== undefined) {
      if (typeof raw.attach !== 'boolean') throw invalidUnit(key, 'attach must be a boolean');
      manifest.attach = raw.attach;
    }

    const timeoutMs = parseTimeout(raw.timeout, key);
    if (raw.timeout !== undefined) {
      manifest.timeout = raw.timeout as string | number;
    }

    let command: string[];
    let commandWasString = false;
    if (raw.command === undefined) {
      const script = join(dir, 'run.sh');
      if (!existsSync(script)) {
        throw invalidUnit(key, `command is required (or provide ${script})`);
      }
      command = [script];
    } else if (typeof raw.command === 'string') {
      if (raw.command.trim().length === 0) throw invalidUnit(key, 'command must not be empty');
      command = [raw.command];
      commandWasString = true;
    } else if (Array.isArray(raw.command)) {
      if (raw.command.length === 0 || raw.command.some((part) => typeof part !== 'string')) {
        throw invalidUnit(key, 'command must be a non-empty string array');
      }
      command = [...(raw.command as string[])];
    } else {
      throw invalidUnit(key, 'command must be a string or string array');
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
      cwd: manifest.cwd ? resolve(dir, manifest.cwd) : null,
      shell: manifest.shell ?? commandWasString,
      timeoutMs,
    };
  }
}

function toSummary(unit: LoadedUnit): UnitSummary {
  return {
    key: unit.key,
    name: unit.manifest.name ?? unit.key,
    ...(unit.manifest.description !== undefined ? { description: unit.manifest.description } : {}),
    ...(unit.manifest.timeout !== undefined ? { timeout: unit.manifest.timeout } : {}),
    source: unit.file,
  };
}

function toDetail(unit: LoadedUnit): UnitDetail {
  return {
    key: unit.key,
    name: unit.manifest.name ?? unit.key,
    ...(unit.manifest.description !== undefined ? { description: unit.manifest.description } : {}),
    source: unit.file,
    manifest: unit.manifest,
    command: unit.command,
    cwd: unit.cwd,
    shell: unit.shell,
    commandWasString: unit.commandWasString,
    timeoutMs: unit.timeoutMs,
  };
}

function parseTimeout(value: unknown, key: string): number | null {
  if (value === undefined) return null;

  if (typeof value === 'number') {
    if (!Number.isInteger(value) || value < 0 || value > MAX_TIMEOUT_MS) {
      throw invalidUnit(key, `timeout must be an integer between 0 and ${MAX_TIMEOUT_MS} ms`);
    }
    return value;
  }

  if (typeof value === 'string') {
    const match = /^(\d+(?:\.\d+)?)(ms|s|m|h|d)?$/.exec(value.trim());
    if (!match) throw invalidUnit(key, `invalid timeout "${value}"`);
    const amount = Number(match[1]);
    const unit = match[2] ?? 'ms';
    const multipliers: Record<string, number> = {
      ms: 1,
      s: 1000,
      m: 60 * 1000,
      h: 60 * 60 * 1000,
      d: 24 * 60 * 60 * 1000,
    };
    const ms = Math.round(amount * (multipliers[unit] ?? 1));
    if (ms > MAX_TIMEOUT_MS) {
      throw invalidUnit(key, `timeout exceeds ${MAX_TIMEOUT_MS} ms`);
    }
    return ms;
  }

  throw invalidUnit(key, 'timeout must be a duration string or milliseconds');
}

function invalidUnit(key: string, message: string): AppError {
  return new AppError(400, 'invalid_unit', `unit ${key}: ${message}`);
}
