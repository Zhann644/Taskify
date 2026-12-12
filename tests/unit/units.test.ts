import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { UsageError } from '../../src/cli/errors';
import { listUnits, loadUnit, resolveUnitCwd, unitSearchDirs } from '../../src/cli/units';
import { makeTempDir, removeTempDir } from '../helpers';

describe('units', () => {
  const dirs: string[] = [];
  const originalUnitsDir = process.env.TASKIFY_UNITS_DIR;
  const originalHome = process.env.HOME;

  function tempDir(): string {
    const dir = makeTempDir();
    dirs.push(dir);
    return dir;
  }

  beforeEach(() => {
    // 隔离用户级 ~/.taskify/units，避免本机已安装的 unit 影响断言。
    process.env.HOME = tempDir();
  });

  function writeUnit(root: string, name: string, manifest: Record<string, unknown>, script?: string): string {
    const unitDir = join(root, '.taskify', 'units', name);
    mkdirSync(unitDir, { recursive: true });
    writeFileSync(join(unitDir, 'unit.json'), JSON.stringify(manifest, null, 2));
    if (script !== undefined) writeFileSync(join(unitDir, 'run.sh'), script, { mode: 0o755 });
    return unitDir;
  }

  afterEach(() => {
    delete process.env.TASKIFY_UNITS_DIR;
    if (originalUnitsDir !== undefined) process.env.TASKIFY_UNITS_DIR = originalUnitsDir;
    if (originalHome !== undefined) process.env.HOME = originalHome;
    else delete process.env.HOME;
    for (const dir of dirs.splice(0)) removeTempDir(dir);
  });

  it('loads a unit and resolves ./run.sh plus relative cwd', () => {
    const root = tempDir();
    const unitDir = writeUnit(
      root,
      'demo',
      {
        name: 'demo task',
        description: 'demo',
        command: ['./run.sh'],
        cwd: '../../..',
        timeout: '5m',
      },
      '#!/bin/sh\n',
    );

    const unit = loadUnit('demo', root);
    expect(unit.key).toBe('demo');
    expect(unit.manifest.name).toBe('demo task');
    expect(unit.command).toEqual([join(unitDir, 'run.sh')]);
    expect(unit.commandWasString).toBe(false);
    expect(resolveUnitCwd(unit)).toBe(root);
    expect(unit.manifest.timeout).toBe('5m');
  });

  it('defaults command to run.sh when omitted', () => {
    const root = tempDir();
    const unitDir = writeUnit(root, 'default', { timeout: '1m' }, '#!/bin/sh\n');
    const unit = loadUnit('default', root);
    expect(unit.command).toEqual([join(unitDir, 'run.sh')]);
  });

  it('supports string commands and listUnits', () => {
    const root = tempDir();
    writeUnit(root, 'alpha', { command: 'echo alpha' });
    writeUnit(root, 'beta', { command: ['sh', '-c', 'echo beta'], env: { FOO: 'bar' } });

    const units = listUnits(root);
    expect(units.map((unit) => unit.key)).toEqual(['alpha', 'beta']);
    expect(units[0]?.commandWasString).toBe(true);
    expect(units[1]?.manifest.env).toEqual({ FOO: 'bar' });
  });

  it('prefers TASKIFY_UNITS_DIR and errors on unknown fields', () => {
    const root = tempDir();
    writeUnit(root, 'project', { command: ['true'] });

    const override = tempDir();
    writeUnit(override, 'external', { command: ['true'] });
    process.env.TASKIFY_UNITS_DIR = join(override, '.taskify', 'units');

    expect(unitSearchDirs(root)[0]).toBe(join(override, '.taskify', 'units'));
    expect(loadUnit('external', root).key).toBe('external');

    const badRoot = tempDir();
    writeUnit(badRoot, 'bad', { command: ['true'], typo: true });
    expect(() => loadUnit('bad', badRoot)).toThrow(UsageError);
  });

  it('errors for a missing unit', () => {
    const root = tempDir();
    expect(() => loadUnit('missing', root)).toThrow(/not found/);
  });
});
