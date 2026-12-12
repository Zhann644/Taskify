import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  configPath,
  getConfigValue,
  loadConfig,
  maskToken,
  resolveServer,
  saveConfig,
  setConfigValue,
} from '../../src/client/config';
import { ConfigError } from '../../src/shared/errors';
import { makeTempDir, removeTempDir } from '../helpers';

describe('client config', () => {
  const originalXdg = process.env.XDG_CONFIG_HOME;
  const originalServer = process.env.TASKIFY_SERVER;
  const originalToken = process.env.TASKIFY_TOKEN;
  let dir: string;

  beforeEach(() => {
    dir = makeTempDir();
    process.env.XDG_CONFIG_HOME = dir;
    delete process.env.TASKIFY_SERVER;
    delete process.env.TASKIFY_TOKEN;
  });

  afterEach(() => {
    restoreEnv('XDG_CONFIG_HOME', originalXdg);
    restoreEnv('TASKIFY_SERVER', originalServer);
    restoreEnv('TASKIFY_TOKEN', originalToken);
    removeTempDir(dir);
  });

  it('uses the default local profile when no config exists', () => {
    expect(configPath()).toBe(`${dir}/taskify/config.json`);
    expect(loadConfig().defaultServer).toBe('local');
    expect(() => resolveServer()).toThrow(ConfigError);
  });

  it('round-trips profiles and tokens', () => {
    saveConfig({
      defaultServer: 'prod',
      servers: {
        prod: { url: 'https://server:7420', token: 'prod-token' },
      },
    });

    const config = loadConfig();
    expect(config.defaultServer).toBe('prod');
    expect(resolveServer()).toMatchObject({ name: 'prod', url: 'https://server:7420', token: 'prod-token' });
  });

  it('honors flag > env > profile precedence', () => {
    saveConfig({
      defaultServer: 'prod',
      servers: {
        prod: { url: 'https://server:7420', token: 'profile-token' },
      },
    });

    process.env.TASKIFY_TOKEN = 'env-token';
    expect(resolveServer().token).toBe('env-token');
    expect(resolveServer({ token: 'flag-token' }).token).toBe('flag-token');

    process.env.TASKIFY_SERVER = 'https://other:7420';
    expect(resolveServer()).toMatchObject({ url: 'https://other:7420', token: 'env-token' });
  });

  it('accepts a URL selector with a token', () => {
    expect(resolveServer({ server: 'http://127.0.0.1:9000', token: 'x' })).toMatchObject({
      url: 'http://127.0.0.1:9000',
      token: 'x',
    });
  });

  it('reads and writes dotted config keys', () => {
    const config = loadConfig();
    setConfigValue(config, 'servers.prod.url', 'https://example.com:8443/');
    setConfigValue(config, 'servers.prod.token', 'secret');
    setConfigValue(config, 'defaultServer', 'prod');
    saveConfig(config);

    const loaded = loadConfig();
    expect(getConfigValue(loaded, 'servers.prod.url')).toBe('https://example.com:8443');
    expect(getConfigValue(loaded, 'servers.prod.token')).toBe('secret');
    expect(getConfigValue(loaded, 'defaultServer')).toBe('prod');
    expect(() => setConfigValue(loaded, 'defaultServer', 'missing')).toThrow();
    expect(() => setConfigValue(loaded, 'bad.key', 'x')).toThrow();
  });

  it('masks tokens for display', () => {
    expect(maskToken(undefined)).toBe('(none)');
    expect(maskToken('short')).toBe('********');
    expect(maskToken('abcdefghijklmnop')).toBe('abcd…mnop');
  });
});

function restoreEnv(key: string, value: string | undefined): void {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}
