import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { UnitStore } from '../../src/server/units';
import { AppError } from '../../src/shared/errors';
import { makeTempDir, removeTempDir } from '../helpers';

describe('UnitStore', () => {
  const dirs: string[] = [];

  function root(): string {
    const dir = makeTempDir();
    dirs.push(dir);
    return dir;
  }

  function writeUnit(
    base: string,
    name: string,
    manifest: Record<string, unknown>,
    script = '#!/bin/sh\n',
  ): string {
    const unitDir = join(base, name);
    mkdirSync(unitDir, { recursive: true });
    writeFileSync(join(unitDir, 'unit.json'), JSON.stringify(manifest, null, 2));
    if (script !== undefined) writeFileSync(join(unitDir, 'run.sh'), script, { mode: 0o755 });
    return unitDir;
  }

  afterEach(() => {
    for (const dir of dirs.splice(0)) removeTempDir(dir);
  });

  it('loads a unit with default run.sh, cwd and timeout', () => {
    const base = root();
    const unitDir = writeUnit(base, 'demo', {
      name: 'demo task',
      description: 'demo',
      timeout: '5m',
    });

    const store = new UnitStore(base);
    const unit = store.get('demo');
    expect(unit.key).toBe('demo');
    expect(unit.name).toBe('demo task');
    expect(unit.command).toEqual([join(unitDir, 'run.sh')]);
    expect(unit.cwd).toBe(unitDir);
    expect(unit.shell).toBe(false);
    expect(unit.timeoutMs).toBe(300_000);
    expect(store.list()).toMatchObject([{ key: 'demo', name: 'demo task', timeout: '5m' }]);
  });

  it('supports string commands, env and explicit cwd', () => {
    const base = root();
    writeUnit(base, 'shell', {
      command: 'echo hello',
      cwd: '..',
      env: { FOO: 'bar' },
      shell: false,
    });

    const unit = new UnitStore(base).get('shell');
    expect(unit.command).toEqual(['echo hello']);
    expect(unit.commandWasString).toBe(true);
    expect(unit.shell).toBe(false);
    expect(unit.manifest.env).toEqual({ FOO: 'bar' });
    expect(unit.cwd).toBe(base);
  });

  it('lists an empty directory', () => {
    expect(new UnitStore(root()).list()).toEqual([]);
  });

  it('rejects unknown fields', () => {
    const base = root();
    writeUnit(base, 'bad', { command: ['true'], typo: true });
    expect(() => new UnitStore(base).get('bad')).toThrow(AppError);
  });

  it('reports missing units with 404', () => {
    const error = (() => {
      try {
        new UnitStore(root()).get('missing');
        return null;
      } catch (caught) {
        return caught;
      }
    })();
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).status).toBe(404);
  });
});
