import { mkdirSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { AppError, errorCodes } from '../shared/errors';
import type { FsEntry, FsListing } from '../shared/types';

/** Keep directory listings bounded so a huge home/root does not flood the UI. */
export const MAX_FS_ENTRIES = 500;
const MAX_PATH_LENGTH = 4096;
const MAX_NAME_LENGTH = 255;

function badRequest(message: string): AppError {
  return new AppError(400, errorCodes.badRequest, message);
}

function forbidden(message: string): AppError {
  return new AppError(403, errorCodes.forbidden, message);
}

function homePath(): string {
  return resolve(homedir());
}

function fsError(error: unknown, target: string): AppError {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  const detail = error instanceof Error ? error.message : String(error);
  switch (code) {
    case 'ENOENT':
      return badRequest(`path not found: ${target}`);
    case 'ENOTDIR':
      return badRequest(`not a directory: ${target}`);
    case 'EACCES':
    case 'EPERM':
    case 'EROFS':
      return forbidden(`permission denied: ${target}`);
    case 'ELOOP':
      return badRequest(`too many symbolic links: ${target}`);
    default:
      return badRequest(`cannot access ${target}: ${detail}`);
  }
}

/**
 * Expand `~`/`~/...` and require an absolute path. Relative paths are rejected
 * so the client never has to guess the daemon working directory.
 */
export function resolveFsPath(raw: string): string {
  const value = raw.trim();
  if (value.includes('\0')) throw badRequest('path must not contain NUL');
  if (value.length > MAX_PATH_LENGTH) throw badRequest(`path must be at most ${MAX_PATH_LENGTH} characters`);
  if (value.length === 0 || value === '~') return homePath();
  if (value.startsWith('~/') || value.startsWith('~\\')) {
    return resolve(homePath(), value.slice(2));
  }
  if (value.startsWith('~')) {
    throw badRequest('only ~ or ~/ paths are supported');
  }
  if (!isAbsolute(value)) {
    throw badRequest('path must be absolute or start with ~');
  }
  return resolve(value);
}

function ensureDirectory(target: string): void {
  let info;
  try {
    info = statSync(target);
  } catch (error) {
    throw fsError(error, target);
  }
  if (!info.isDirectory()) throw badRequest(`not a directory: ${target}`);
}

function isHiddenName(name: string): boolean {
  return name.startsWith('.');
}

function isDirectoryEntry(parent: string, name: string, isDirectory: boolean, isSymbolicLink: boolean): boolean {
  if (isDirectory) return true;
  if (!isSymbolicLink) return false;
  try {
    return statSync(join(parent, name)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * List only directories under `rawPath`. Hidden entries are dot-prefixed and
 * are omitted unless explicitly requested. Symlinked directories are followed.
 */
export function listDirectories(rawPath: string | null | undefined, includeHidden: boolean): FsListing {
  const target = resolveFsPath(rawPath ?? '');
  ensureDirectory(target);

  let dirents;
  try {
    dirents = readdirSync(target, { withFileTypes: true });
  } catch (error) {
    throw fsError(error, target);
  }

  const entries: FsEntry[] = [];
  for (const entry of dirents) {
    const hidden = isHiddenName(entry.name);
    if (hidden && !includeHidden) continue;
    if (!isDirectoryEntry(target, entry.name, entry.isDirectory(), entry.isSymbolicLink())) continue;
    entries.push({ name: entry.name, path: join(target, entry.name), hidden });
  }

  entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));

  const truncated = entries.length > MAX_FS_ENTRIES;
  const parentPath = dirname(target);
  return {
    path: target,
    parent: parentPath === target ? null : parentPath,
    home: homePath(),
    entries: truncated ? entries.slice(0, MAX_FS_ENTRIES) : entries,
    truncated,
  };
}

function validateDirectoryName(raw: unknown): string {
  if (typeof raw !== 'string') throw badRequest('name must be a string');
  if (raw.length === 0 || raw.trim().length === 0) throw badRequest('name must not be empty');
  if (raw !== raw.trim()) throw badRequest('name must not start or end with whitespace');
  if (raw.length > MAX_NAME_LENGTH) throw badRequest(`name must be at most ${MAX_NAME_LENGTH} characters`);
  if (raw === '.' || raw.includes('..')) throw badRequest('name must not contain ..');
  if (raw.includes('/') || raw.includes('\\')) throw badRequest('name must not contain path separators');
  if (/[\u0000-\u001f\u007f]/.test(raw)) throw badRequest('name must not contain control characters');
  return raw;
}

function createOneDirectory(target: string): string {
  const parent = dirname(target);
  if (parent === target) throw badRequest('cannot create the filesystem root');
  ensureDirectory(parent);
  try {
    mkdirSync(target);
    return target;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code === 'EEXIST') {
      throw new AppError(409, errorCodes.conflict, `path already exists: ${target}`);
    }
    throw fsError(error, target);
  }
}

/**
 * Create exactly one directory. Accepts either `{ parent, name }` (used by the
 * desktop picker) or `{ path }`. Nested creation is intentionally unsupported.
 */
export function createDirectory(body: unknown): string {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw badRequest('request body must be an object');
  }
  const record = body as Record<string, unknown>;
  const hasPath = record.path !== undefined;
  const hasParentOrName = record.parent !== undefined || record.name !== undefined;
  if (hasPath && hasParentOrName) {
    throw badRequest('provide either path or parent+name, not both');
  }

  if (hasPath) {
    if (typeof record.path !== 'string' || record.path.trim().length === 0) {
      throw badRequest('path must be a non-empty string');
    }
    const target = resolveFsPath(record.path);
    const name = basename(target);
    validateDirectoryName(name);
    return createOneDirectory(target);
  }

  if (typeof record.parent !== 'string') throw badRequest('parent must be a string');
  const parent = resolveFsPath(record.parent);
  const name = validateDirectoryName(record.name);
  const target = join(parent, name);
  if (dirname(target) !== parent) throw badRequest('invalid directory name');
  return createOneDirectory(target);
}
