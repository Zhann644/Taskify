import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { clearLogOffset, getLogOffset, setLogOffset } from '../../src/client/log-offsets';
import { configFile } from '../../src/shared/paths';
import { makeTempDir, removeTempDir } from '../helpers';

describe('log offsets', () => {
  const originalConfigHome = process.env.XDG_CONFIG_HOME;
  const dirs: string[] = [];

  beforeEach(() => {
    const dir = makeTempDir();
    dirs.push(dir);
    process.env.XDG_CONFIG_HOME = dir;
  });

  afterEach(() => {
    if (originalConfigHome !== undefined) process.env.XDG_CONFIG_HOME = originalConfigHome;
    else delete process.env.XDG_CONFIG_HOME;
    for (const dir of dirs.splice(0)) removeTempDir(dir);
  });

  it('stores, updates and clears per-server/task offsets', () => {
    expect(getLogOffset('http://127.0.0.1:7420', '42')).toBeUndefined();

    setLogOffset('http://127.0.0.1:7420', '42', 0);
    expect(getLogOffset('http://127.0.0.1:7420', '42')).toBe(0);

    setLogOffset('http://127.0.0.1:7420/', '42', 123);
    expect(getLogOffset('http://127.0.0.1:7420', '42')).toBe(123);
    expect(getLogOffset('http://other:7420', '42')).toBeUndefined();
    expect(getLogOffset('http://127.0.0.1:7420', '43')).toBeUndefined();

    clearLogOffset('http://127.0.0.1:7420', '42');
    expect(getLogOffset('http://127.0.0.1:7420', '42')).toBeUndefined();
  });

  it('ignores corrupt offset files', () => {
    const file = join(dirname(configFile()), 'log-offsets.json');
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, 'not json');
    expect(getLogOffset('http://127.0.0.1:7420', '42')).toBeUndefined();
  });

  it('does not persist invalid offsets', () => {
    setLogOffset('http://127.0.0.1:7420', '42', -1);
    expect(getLogOffset('http://127.0.0.1:7420', '42')).toBeUndefined();
    setLogOffset('http://127.0.0.1:7420', '42', 1.5);
    expect(getLogOffset('http://127.0.0.1:7420', '42')).toBeUndefined();
  });
});
