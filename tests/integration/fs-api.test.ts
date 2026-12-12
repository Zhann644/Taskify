import { chmodSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ApiClient } from '../../src/client/api';
import { MAX_FS_ENTRIES } from '../../src/server/fs';
import { createTaskifyServer, type TaskifyServer } from '../../src/server/server';
import { makeTempDir, removeTempDir } from '../helpers';

describe('filesystem API', () => {
  let dir: string;
  let root: string;
  let server: TaskifyServer;
  let client: ApiClient;

  beforeEach(async () => {
    dir = makeTempDir();
    root = join(dir, 'root');
    mkdirSync(join(root, 'alpha'), { recursive: true });
    mkdirSync(join(root, 'beta'));
    mkdirSync(join(root, '.hidden'));
    writeFileSync(join(root, 'note.txt'), 'not a directory');
    server = await createTaskifyServer({
      stateDir: join(dir, 'state'),
      host: '127.0.0.1',
      port: 0,
      pty: false,
    });
    client = new ApiClient({ url: server.url, token: server.token });
  }, 20_000);

  afterEach(async () => {
    await server.close();
    removeTempDir(dir);
  }, 20_000);

  it('lists directories only and hides dot-prefixed entries by default', async () => {
    const listing = await client.listDirectories(root);

    expect(listing.path).toBe(resolve(root));
    expect(listing.parent).toBe(dirname(resolve(root)));
    expect(listing.home).toBe(resolve(homedir()));
    expect(listing.truncated).toBe(false);
    expect(listing.entries.map((entry) => entry.name)).toEqual(['alpha', 'beta']);
    expect(listing.entries.every((entry) => entry.path.startsWith(resolve(root)))).toBe(true);
    expect(listing.entries.find((entry) => entry.name === 'alpha')?.hidden).toBe(false);

    const withHidden = await client.listDirectories(root, true);
    expect(withHidden.entries).toHaveLength(3);
    expect(withHidden.entries.map((entry) => entry.name)).toEqual(
      expect.arrayContaining(['.hidden', 'alpha', 'beta']),
    );
    expect(withHidden.entries.find((entry) => entry.name === '.hidden')?.hidden).toBe(true);
  });

  it('defaults to the daemon home and supports ~', async () => {
    const home = resolve(homedir());
    expect((await client.listDirectories()).path).toBe(home);
    expect((await client.listDirectories('~')).path).toBe(home);
    expect((await client.listDirectories('~/')).path).toBe(home);
  });

  it('creates one directory with parent+name and returns the new path', async () => {
    const created = await client.createDirectory({ parent: root, name: 'created' });
    expect(created).toBe(join(resolve(root), 'created'));
    expect(statSync(created).isDirectory()).toBe(true);

    const listing = await client.listDirectories(root);
    expect(listing.entries.map((entry) => entry.name)).toContain('created');
  });

  it('creates a directory from a path', async () => {
    const target = join(root, 'by-path');
    expect(await client.createDirectory({ path: target })).toBe(target);
    expect(statSync(target).isDirectory()).toBe(true);
  });

  it('rejects invalid directory names', async () => {
    for (const name of ['', ' ', '.', '..', 'a/b', 'a\\b', 'a..b', ' padded']) {
      await expect(client.createDirectory({ parent: root, name })).rejects.toMatchObject({
        status: 400,
      });
    }
  });

  it('rejects relative, missing and non-directory paths', async () => {
    await expect(client.listDirectories('relative/path')).rejects.toMatchObject({ status: 400 });
    await expect(client.listDirectories(join(root, 'missing'))).rejects.toMatchObject({ status: 400 });
    await expect(client.listDirectories(join(root, 'note.txt'))).rejects.toMatchObject({ status: 400 });
    await expect(client.createDirectory({ path: join(root, 'missing', 'child') })).rejects.toMatchObject({
      status: 400,
    });
    await expect(client.createDirectory({ path: '/' })).rejects.toMatchObject({
      status: 400,
    });
  });

  it('reports duplicate directories as a conflict', async () => {
    await client.createDirectory({ parent: root, name: 'dupe' });
    await expect(client.createDirectory({ parent: root, name: 'dupe' })).rejects.toMatchObject({
      status: 409,
      code: 'conflict',
    });
  });

  it('caps huge listings and marks them truncated', async () => {
    const big = join(root, 'big');
    mkdirSync(big);
    for (let index = 0; index < MAX_FS_ENTRIES + 5; index += 1) {
      mkdirSync(join(big, `dir-${String(index).padStart(3, '0')}`));
    }

    const listing = await client.listDirectories(big);
    expect(listing.entries).toHaveLength(MAX_FS_ENTRIES);
    expect(listing.truncated).toBe(true);
  });

  it('returns 403 for an unreadable directory when not running as root', async () => {
    if (process.platform === 'win32' || typeof process.getuid !== 'function' || process.getuid() === 0) {
      return;
    }
    const denied = join(root, 'denied');
    mkdirSync(denied);
    chmodSync(denied, 0o000);
    try {
      await expect(client.listDirectories(denied)).rejects.toMatchObject({ status: 403, code: 'forbidden' });
    } finally {
      chmodSync(denied, 0o700);
    }
  });

  it('requires the admin token', async () => {
    const unauthorized = new ApiClient({ url: server.url, token: 'wrong' });
    await expect(unauthorized.listDirectories(root)).rejects.toMatchObject({ status: 401 });
  });
});
