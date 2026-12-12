import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ApiClient } from '../../src/client/api';
import { createTaskifyServer, type TaskifyServer } from '../../src/server/server';
import { makeTempDir, removeTempDir } from '../helpers';

describe('units API', () => {
  let dir: string;
  let unitsDir: string;
  let server: TaskifyServer;
  let client: ApiClient;

  beforeEach(async () => {
    dir = makeTempDir();
    unitsDir = join(dir, 'units');
    const unitDir = join(unitsDir, 'hello');
    mkdirSync(unitDir, { recursive: true });
    writeFileSync(
      join(unitDir, 'unit.json'),
      JSON.stringify({
        name: 'hello-unit',
        description: 'api test unit',
        command: ['sh', '-c', 'echo hello'],
        timeout: '5m',
      }),
    );
    server = await createTaskifyServer({
      stateDir: join(dir, 'state'),
      unitsDir,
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

  it('lists and shows server-side units', async () => {
    const units = await client.listUnits();
    expect(units).toMatchObject([
      {
        key: 'hello',
        name: 'hello-unit',
        description: 'api test unit',
        timeout: '5m',
      },
    ]);
    expect(units[0]?.source).toBe(join(unitsDir, 'hello', 'unit.json'));

    const unit = await client.getUnit('hello');
    expect(unit).toMatchObject({
      key: 'hello',
      name: 'hello-unit',
      cwd: join(unitsDir, 'hello'),
      timeoutMs: 300_000,
      shell: false,
    });
    expect(unit.command).toEqual(['sh', '-c', 'echo hello']);
  });

  it('requires the admin token', async () => {
    const unauthorized = new ApiClient({ url: server.url, token: 'wrong' });
    await expect(unauthorized.listUnits()).rejects.toMatchObject({ status: 401 });
  });

  it('returns 404 for a missing unit', async () => {
    await expect(client.getUnit('missing')).rejects.toMatchObject({ status: 404, code: 'not_found' });
  });
});
