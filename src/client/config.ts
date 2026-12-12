import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { ConfigError } from '../shared/errors';
import { configFile } from '../shared/paths';

export interface ServerProfile {
  url: string;
  token?: string;
}

export interface ClientConfig {
  defaultServer: string;
  servers: Record<string, ServerProfile>;
}

export interface ResolvedServer {
  name: string;
  url: string;
  token: string;
}

export interface TaskContext {
  taskId: string;
  url: string;
  token: string;
}

const DEFAULT_URL = 'http://127.0.0.1:7420';

export function configPath(): string {
  return configFile();
}

export function defaultConfig(): ClientConfig {
  return {
    defaultServer: 'local',
    servers: {
      local: { url: DEFAULT_URL },
    },
  };
}

export function loadConfig(): ClientConfig {
  const file = configFile();
  if (!existsSync(file)) return defaultConfig();

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new Error(`invalid config file: ${file}`);
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`invalid config file: ${file}`);
  }

  const raw = parsed as Partial<ClientConfig>;
  const servers: Record<string, ServerProfile> = {};
  if (raw.servers && typeof raw.servers === 'object' && !Array.isArray(raw.servers)) {
    for (const [name, profile] of Object.entries(raw.servers)) {
      if (!profile || typeof profile !== 'object') continue;
      const item = profile as Partial<ServerProfile>;
      if (typeof item.url !== 'string' || item.url.length === 0) continue;
      servers[name] = {
        url: item.url.replace(/\/+$/, ''),
        ...(typeof item.token === 'string' && item.token.length > 0 ? { token: item.token } : {}),
      };
    }
  }

  const defaultServer =
    typeof raw.defaultServer === 'string' && raw.defaultServer.length > 0 ? raw.defaultServer : 'local';

  return {
    defaultServer,
    servers: Object.keys(servers).length > 0 ? servers : defaultConfig().servers,
  };
}

export function saveConfig(config: ClientConfig): void {
  const file = configFile();
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, file);
  try {
    chmodSync(file, 0o600);
  } catch {
    // 忽略权限调整失败。
  }
}

/**
 * 解析要访问的服务端。优先级：--server > TASKIFY_SERVER > defaultServer。
 * token 优先级：--token > TASKIFY_TOKEN > profile.token。
 */
export function resolveServer(options: { server?: string; token?: string } = {}): ResolvedServer {
  const config = loadConfig();
  const selector = options.server ?? process.env.TASKIFY_SERVER ?? config.defaultServer ?? 'local';
  const explicitToken = options.token ?? process.env.TASKIFY_TOKEN;

  if (/^https?:\/\//i.test(selector)) {
    const token = explicitToken;
    if (!token) {
      throw new ConfigError(`no token for ${selector}; pass --token or set TASKIFY_TOKEN`);
    }
    return { name: selector, url: normalizeUrl(selector), token };
  }

  const profile = config.servers[selector];
  if (!profile) {
    const names = Object.keys(config.servers).join(', ');
    throw new Error(`unknown server profile "${selector}" (available: ${names || 'none'}); use --server <name|url>`);
  }

  const token = explicitToken ?? profile.token;
  if (!token) {
    throw new ConfigError(
      `no token configured for "${selector}"; run "taskify token --save" on the server host, or pass --token`,
    );
  }

  return { name: selector, url: normalizeUrl(profile.url), token };
}

/** 任务内部通过注入的 TASKIFY_* 环境变量定位自己的 API。 */
export function resolveTaskContext(env: NodeJS.ProcessEnv = process.env): TaskContext | null {
  const taskId = env.TASKIFY_TASK_ID;
  const token = env.TASKIFY_TASK_TOKEN;
  const url = env.TASKIFY_API_URL;
  if (!taskId || !token || !url) return null;
  return { taskId, url: normalizeUrl(url), token };
}

export function getConfigValue(config: ClientConfig, key: string): string | undefined {
  if (key === 'defaultServer') return config.defaultServer;
  const match = /^servers\.([^.]+)\.(url|token)$/.exec(key);
  if (!match) return undefined;
  const [, name, field] = match as unknown as [string, string, 'url' | 'token'];
  return config.servers[name]?.[field];
}

export function setConfigValue(config: ClientConfig, key: string, value: string): void {
  if (key === 'defaultServer') {
    if (!config.servers[value]) {
      throw new Error(`defaultServer "${value}" is not configured`);
    }
    config.defaultServer = value;
    return;
  }

  const match = /^servers\.([^.]+)\.(url|token)$/.exec(key);
  if (!match) {
    throw new Error(`unsupported config key: ${key} (expected defaultServer or servers.<name>.url|token)`);
  }
  const [, name, field] = match as unknown as [string, string, 'url' | 'token'];
  const profile = config.servers[name] ?? { url: DEFAULT_URL };
  if (field === 'url') {
    normalizeUrl(value);
    profile.url = normalizeUrl(value);
  } else {
    if (value.length === 0) throw new Error('token must not be empty');
    profile.token = value;
  }
  config.servers[name] = profile;
}

export function normalizeUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`invalid server URL: ${value}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`unsupported server URL protocol: ${url.protocol}`);
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

export function maskToken(token: string | undefined): string {
  if (!token) return '(none)';
  if (token.length <= 8) return '********';
  return `${token.slice(0, 4)}…${token.slice(-4)}`;
}
