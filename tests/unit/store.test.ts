import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Store } from '../../src/server/store';
import { makeTask, makeTempDir, removeTempDir } from '../helpers';

describe('Store', () => {
  let dir: string;

  beforeEach(() => {
    dir = makeTempDir();
  });

  afterEach(() => {
    removeTempDir(dir);
  });

  it('persists tasks atomically and reloads them', () => {
    const store = new Store(dir);
    store.upsert(makeTask());
    store.flush();
    store.close();

    const raw = readFileSync(join(dir, 'state.json'), 'utf8');
    expect(JSON.parse(raw)).toMatchObject({ schemaVersion: 1 });

    const reloaded = new Store(dir);
    reloaded.load();
    expect(reloaded.get('t_abc123')?.name).toBe('test task');
  });

  it('marks interrupted running tasks as lost on load', () => {
    const store = new Store(dir);
    const task = makeTask({
      status: 'running',
      state: 'polling',
      progress: 40,
      revision: 3,
    });
    store.upsert(task);
    store.flush();

    const reloaded = new Store(dir);
    reloaded.load();
    const loaded = reloaded.get('t_abc123');
    expect(loaded?.status).toBe('lost');
    expect(loaded?.endedAt).not.toBeNull();
    expect(loaded?.state).toBe('polling');
    expect(loaded?.progress).toBe(40);
    expect(loaded?.revision).toBe(4);
  });

  it('allocates persistent numeric ids without reusing deleted ids', () => {
    const store = new Store(dir);
    expect(store.allocateTaskId()).toBe('1');
    expect(store.allocateTaskId()).toBe('2');
    expect(store.allocateTaskId()).toBe('3');
    store.upsert(makeTask({ id: '1', logFile: 'logs/1.log' }));
    store.upsert(makeTask({ id: '3', logFile: 'logs/3.log' }));
    store.flush();
    store.close();

    const reloaded = new Store(dir);
    reloaded.load();
    expect(reloaded.allocateTaskId()).toBe('4');
    reloaded.remove('3');
    reloaded.flush();

    const third = new Store(dir);
    third.load();
    expect(third.allocateTaskId()).toBe('5');
  });

  it('removes tasks and reports counts', () => {
    const store = new Store(dir);
    store.upsert(makeTask({ id: 't_aaa111', status: 'running' }));
    store.upsert(makeTask({ id: 't_bbb222', status: 'exited', endedAt: new Date().toISOString() }));

    expect(store.counts().running).toBe(1);
    expect(store.counts().exited).toBe(1);
    expect(store.remove('t_aaa111')).toBe(true);
    expect(store.remove('t_aaa111')).toBe(false);
    expect(store.get('t_aaa111')).toBeUndefined();
  });

  it('quarantines a corrupt state file instead of crashing', () => {
    const file = join(dir, 'state.json');
    writeFileSync(file, '{ not json');

    const store = new Store(dir);
    store.load();

    expect(store.list()).toHaveLength(0);
    expect(existsSync(file)).toBe(false);
  });
});
