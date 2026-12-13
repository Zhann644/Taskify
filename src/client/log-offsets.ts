import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { configFile } from '../shared/paths';

interface OffsetFile {
  version: 1;
  offsets: Record<string, number>;
}

function offsetsFile(): string {
  return join(dirname(configFile()), 'log-offsets.json');
}

function offsetKey(serverUrl: string, taskId: string): string {
  return `${encodeURIComponent(serverUrl.replace(/\/+$/, ''))}#${taskId}`;
}

function readOffsets(): OffsetFile {
  const file = offsetsFile();
  if (!existsSync(file)) return { version: 1, offsets: {} };

  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<OffsetFile>;
    if (!parsed || typeof parsed !== 'object' || !parsed.offsets || typeof parsed.offsets !== 'object') {
      return { version: 1, offsets: {} };
    }
    const offsets: Record<string, number> = {};
    for (const [key, value] of Object.entries(parsed.offsets)) {
      if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) offsets[key] = value;
    }
    return { version: 1, offsets };
  } catch {
    return { version: 1, offsets: {} };
  }
}

function writeOffsets(data: OffsetFile): void {
  const file = offsetsFile();
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  renameSync(temp, file);
  try {
    chmodSync(file, 0o600);
  } catch {
    // 忽略权限调整失败。
  }
}

export function getLogOffset(serverUrl: string, taskId: string): number | undefined {
  return readOffsets().offsets[offsetKey(serverUrl, taskId)];
}

export function setLogOffset(serverUrl: string, taskId: string, offset: number): void {
  if (!Number.isSafeInteger(offset) || offset < 0) return;
  const data = readOffsets();
  const key = offsetKey(serverUrl, taskId);
  if (data.offsets[key] === offset) return;
  data.offsets[key] = offset;
  writeOffsets(data);
}

export function clearLogOffset(serverUrl: string, taskId: string): void {
  const data = readOffsets();
  const key = offsetKey(serverUrl, taskId);
  if (!(key in data.offsets)) return;
  delete data.offsets[key];
  writeOffsets(data);
}
