import { chmodSync, existsSync, readFileSync, statSync, writeFileSync, openSync, readSync, closeSync } from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { AppError, errorCodes, isAppError } from '../shared/errors';
import { newSecret } from '../shared/id';
import {
  DEFAULT_HOST,
  DEFAULT_PORT,
  EVENT_RING_SIZE,
  MAX_BODY_BYTES,
  MAX_CONCURRENT_TASKS,
  ensurePrivateDir,
  logsDir,
  stateDir,
  tokenFile,
} from '../shared/paths';
import { SSE_HEARTBEAT_MS, TASK_ID_RE } from '../shared/protocol';
import type { BackendPreference, CreateTaskRequest, ServerEvent, ServerInfo, TaskStateUpdate, TaskStatus } from '../shared/types';
import { VERSION } from '../shared/version';
import { Auth, type Principal } from './auth';
import { EventBus, matchesFilter } from './event-bus';
import { SessionManager } from './session-manager';
import { Store } from './store';
import type { EventFilter } from '../shared/types';
import { probePtyAvailable } from './backends/pty';

export interface CreateServerOptions {
  host?: string;
  port?: number;
  stateDir?: string;
  token?: string;
  maxTasks?: number;
  backend?: BackendPreference;
  /** 强制关闭 PTY（测试用）。 */
  pty?: boolean;
  apiUrl?: string;
  quiet?: boolean;
}

export interface TaskifyServer {
  url: string;
  host: string;
  port: number;
  token: string;
  tokenCreated: boolean;
  store: Store;
  bus: EventBus;
  auth: Auth;
  manager: SessionManager;
  info(): ServerInfo;
  close(): Promise<void>;
}

interface ServerContext {
  host: string;
  port: number;
  maxTasks: number;
  startedAt: number;
  store: Store;
  bus: EventBus;
  auth: Auth;
  manager: SessionManager;
  token: string;
  sseClients: Set<ServerResponse>;
  info(): ServerInfo;
  close(): Promise<void>;
}

export async function createTaskifyServer(options: CreateServerOptions = {}): Promise<TaskifyServer> {
  const host = options.host ?? DEFAULT_HOST;
  const port = options.port ?? DEFAULT_PORT;
  const dir = options.stateDir ?? stateDir();
  ensurePrivateDir(dir);
  ensurePrivateDir(logsDir(dir));

  const { token, created } = loadOrCreateToken(dir, options.token);
  const store = new Store(dir);
  store.load();
  const bus = new EventBus(EVENT_RING_SIZE);
  const auth = new Auth(token);
  const ptyAvailable = options.pty === false ? false : await probePtyAvailable();
  const maxTasks = options.maxTasks ?? MAX_CONCURRENT_TASKS;

  const manager = new SessionManager({
    stateDir: dir,
    store,
    bus,
    auth,
    ptyAvailable,
    defaultBackend: options.backend ?? 'auto',
    maxTasks,
  });

  const startedAt = Date.now();
  const sseClients = new Set<ServerResponse>();
  let closePromise: Promise<void> | null = null;

  const context: ServerContext = {
    host,
    port,
    maxTasks,
    startedAt,
    store,
    bus,
    auth,
    manager,
    token,
    sseClients,
    info: () => buildInfo(context),
    close: () => {
      closePromise ??= closeServer(context, server);
      return closePromise;
    },
  };

  const server = http.createServer((req, res) => {
    void handleRequest(req, res, context).catch((error: unknown) => {
      handleRequestError(res, error);
    });
  });
  server.requestTimeout = 0;
  server.headersTimeout = 60_000;

  await listen(server, port, host);
  const address = server.address() as AddressInfo | null;
  const actualPort = address && typeof address === 'object' ? address.port : port;
  context.port = actualPort;

  const apiUrl = options.apiUrl ?? `http://${taskApiHost(host)}:${actualPort}`;
  manager.setApiUrl(apiUrl);

  bus.publish('server.ready', { version: VERSION, instanceId: bus.instanceId });

  return {
    url: `http://${hostForUrl(host)}:${actualPort}`,
    host,
    port: actualPort,
    token,
    tokenCreated: created,
    store,
    bus,
    auth,
    manager,
    info: () => buildInfo(context),
    close: () => context.close(),
  };
}

async function handleRequest(req: IncomingMessage, res: ServerResponse, ctx: ServerContext): Promise<void> {
  const method = req.method ?? 'GET';
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
  const path = url.pathname;

  const principal = ctx.auth.authenticate(req.headers.authorization);
  if (!principal) {
    throw new AppError(401, errorCodes.unauthorized, 'missing or invalid token');
  }

  if (path === '/v1/events') {
    if (method !== 'GET') throw methodNotAllowed(method, path);
    handleSse(req, res, ctx, principal);
    return;
  }

  if (path === '/v1/info') {
    if (method !== 'GET') throw methodNotAllowed(method, path);
    sendJson(res, 200, ctx.info());
    return;
  }

  if (path === '/v1/admin/shutdown') {
    if (method !== 'POST') throw methodNotAllowed(method, path);
    requireAdmin(principal);
    sendJson(res, 202, { ok: true, message: 'shutting down' });
    setTimeout(() => {
      void ctx.close();
    }, 10);
    return;
  }

  if (path === '/v1/tasks') {
    if (method === 'GET') {
      requireAdmin(principal);
      const all = isTruthy(url.searchParams.get('all'));
      const status = url.searchParams.get('status') ?? undefined;
      const updatedSince = url.searchParams.get('updatedSince') ?? undefined;
      const tasks = ctx.manager.list({
        all,
        status: status as TaskStatus | undefined,
        updatedSince,
      });
      sendJson(res, 200, { tasks });
      return;
    }

    if (method === 'POST') {
      requireAdmin(principal);
      const body = (await readJson(req)) as CreateTaskRequest;
      const task = await ctx.manager.create(body);
      sendJson(res, 201, task);
      return;
    }

    throw methodNotAllowed(method, path);
  }

  const match = /^\/v1\/tasks\/([0-9]+|t_[a-z0-9]{6})(?:\/(state|input|resize|signal|logs|ack))?$/.exec(path);
  if (match) {
    const taskId = match[1] as string;
    if (!TASK_ID_RE.test(taskId)) throw new AppError(404, errorCodes.notFound, 'task not found');
    const action = match[2];

    if (!action && method === 'GET') {
      assertTaskRead(principal, taskId);
      sendJson(res, 200, ctx.manager.get(taskId));
      return;
    }

    if (!action && method === 'DELETE') {
      requireAdmin(principal);
      const force = isTruthy(url.searchParams.get('force'));
      const task = ctx.manager.remove(taskId, force);
      sendJson(res, 200, { ok: true, id: task.id });
      return;
    }

    if (action === 'state' && method === 'POST') {
      assertTaskRead(principal, taskId);
      const body = (await readJson(req)) as TaskStateUpdate;
      const task = ctx.manager.updateState(taskId, body);
      sendJson(res, 200, task);
      return;
    }

    if (action === 'logs' && method === 'GET') {
      assertTaskRead(principal, taskId);
      const offsetParam = url.searchParams.get('offset');
      const tailParam = url.searchParams.get('tail');
      const offset = offsetParam === null ? undefined : parseInteger(offsetParam, 'offset', 0, Number.MAX_SAFE_INTEGER);
      const tail = tailParam === null ? 64 * 1024 : parseInteger(tailParam, 'tail', 0, 4 * 1024 * 1024);
      const logPath = ctx.manager.logPath(taskId);
      const { data, end, size } = readLogFile(logPath, offset, tail);
      res.writeHead(200, {
        'content-type': 'application/octet-stream',
        'x-taskify-offset': String(end),
        'x-taskify-size': String(size),
      });
      res.end(data);
      return;
    }

    if (action === 'ack' && method === 'POST') {
      requireAdmin(principal);
      const acknowledged = ctx.manager.acknowledge(taskId);
      sendJson(res, 200, { ok: true, id: acknowledged.id });
      return;
    }

    if (action === 'input' && method === 'POST') {
      requireAdmin(principal);
      const body = (await readJson(req)) as { data?: unknown; enter?: unknown };
      if (typeof body?.data !== 'string') {
        throw new AppError(400, errorCodes.badRequest, 'data must be a string');
      }
      const bytes = ctx.manager.input(taskId, body.data, body.enter === true);
      sendJson(res, 200, { ok: true, bytes });
      return;
    }

    if (action === 'resize' && method === 'POST') {
      requireAdmin(principal);
      const body = (await readJson(req)) as { cols?: unknown; rows?: unknown };
      const cols = parseInteger(body?.cols, 'cols', 20, 500);
      const rows = parseInteger(body?.rows, 'rows', 5, 200);
      ctx.manager.resize(taskId, cols, rows);
      sendJson(res, 200, { ok: true, cols, rows });
      return;
    }

    if (action === 'signal' && method === 'POST') {
      requireAdmin(principal);
      const body = (await readJson(req)) as { signal?: unknown; escalate?: unknown };
      if (typeof body?.signal !== 'string') {
        throw new AppError(400, errorCodes.badRequest, 'signal must be a string');
      }
      const task = ctx.manager.signal(taskId, body.signal, body.escalate !== false);
      sendJson(res, 200, task);
      return;
    }

    throw methodNotAllowed(method, path);
  }

  throw new AppError(404, errorCodes.notFound, `route not found: ${method} ${path}`);
}

function handleSse(req: IncomingMessage, res: ServerResponse, ctx: ServerContext, principal: Principal): void {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const requestedTask = url.searchParams.get('task') ?? undefined;

  if (principal.role === 'task' && requestedTask && requestedTask !== principal.taskId) {
    throw new AppError(403, errorCodes.forbidden, 'task token cannot subscribe to another task');
  }
  const taskId = principal.role === 'task' ? principal.taskId : requestedTask;

  const typesParam = url.searchParams.get('types');
  const types =
    typesParam && typesParam !== '*' ? new Set(typesParam.split(',').map((value) => value.trim()).filter(Boolean)) : undefined;
  const filter: EventFilter = { taskId, types };

  const rawLastId = req.headers['last-event-id'];
  const lastId = Number(Array.isArray(rawLastId) ? rawLastId[0] : (rawLastId ?? 0));

  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  res.flushHeaders();
  res.setTimeout(0);
  req.socket.setTimeout(0);
  res.write('retry: 3000\n\n');

  let closed = false;
  let unsubscribe: () => void = () => {};
  let heartbeat: NodeJS.Timeout | null = null;
  const cleanup = (): void => {
    if (closed) return;
    closed = true;
    if (heartbeat) clearInterval(heartbeat);
    unsubscribe();
    ctx.sseClients.delete(res);
  };

  const writeFrame = (event: { type: string; seq: number; at: string; taskId?: string; data: unknown }): void => {
    if (closed) return;
    try {
      res.write(`event: ${event.type}\nid: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`);
    } catch {
      cleanup();
    }
  };

  let replaying = true;
  const queued: ServerEvent[] = [];
  unsubscribe = ctx.bus.subscribe((event) => {
    if (!matchesFilter(event, filter)) return;
    if (replaying) queued.push(event);
    else writeFrame(event);
  });

  const replay = ctx.bus.replayAfter(Number.isFinite(lastId) ? lastId : 0, filter);
  if (replay.reset) {
    writeFrame({
      type: 'server.reset',
      seq: ctx.bus.currentSeq,
      at: new Date().toISOString(),
      data: {
        reason: 'replay_unavailable',
        instanceId: ctx.bus.instanceId,
        currentSeq: ctx.bus.currentSeq,
      },
    });
  } else {
    for (const event of replay.events) writeFrame(event);
  }
  replaying = false;
  for (const event of queued.splice(0)) writeFrame(event);

  heartbeat = setInterval(() => {
    if (closed) return;
    try {
      res.write(': ping\n\n');
    } catch {
      cleanup();
    }
  }, SSE_HEARTBEAT_MS);
  heartbeat.unref();

  res.on('close', cleanup);
  ctx.sseClients.add(res);
}

async function closeServer(ctx: ServerContext, server: http.Server): Promise<void> {
  ctx.bus.publish('server.stopping', { instanceId: ctx.bus.instanceId });

  for (const res of ctx.sseClients) {
    try {
      res.end();
    } catch {
      // 忽略。
    }
  }
  ctx.sseClients.clear();

  await new Promise<void>((resolvePromise) => {
    server.close(() => resolvePromise());
    server.closeIdleConnections?.();
  });

  await ctx.manager.shutdown();
  ctx.store.close();
}

function listen(server: http.Server, port: number, host: string): Promise<void> {
  return new Promise<void>((resolvePromise, reject) => {
    const onError = (error: Error): void => {
      server.off('error', onError);
      reject(error);
    };
    server.once('error', onError);
    server.listen(port, host, () => {
      server.off('error', onError);
      resolvePromise();
    });
  });
}

function buildInfo(ctx: ServerContext): ServerInfo {
  return {
    version: VERSION,
    node: process.version,
    platform: `${process.platform}-${process.arch}`,
    uptimeSec: Math.floor((Date.now() - ctx.startedAt) / 1000),
    pid: process.pid,
    instanceId: ctx.bus.instanceId,
    host: ctx.host,
    port: ctx.port,
    ptyAvailable: ctx.manager.ptyEnabled,
    defaultBackend: ctx.manager.defaultBackendPreference,
    maxTasks: ctx.maxTasks,
    eventSeq: ctx.bus.currentSeq,
    taskCounts: ctx.manager.counts(),
  };
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buf.length;
    if (size > MAX_BODY_BYTES) {
      throw new AppError(413, errorCodes.payloadTooLarge, `request body exceeds ${MAX_BODY_BYTES} bytes`);
    }
    chunks.push(buf);
  }
  if (size === 0) return undefined;
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new AppError(400, errorCodes.invalidJson, 'request body is not valid JSON');
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function handleRequestError(res: ServerResponse, error: unknown): void {
  if (res.headersSent) {
    res.end();
    return;
  }
  if (isAppError(error)) {
    const headers: Record<string, string> = {};
    if (error.status === 401) headers['www-authenticate'] = 'Bearer';
    res.writeHead(error.status, { 'content-type': 'application/json; charset=utf-8', ...headers });
    res.end(JSON.stringify({ error: { code: error.code, message: error.message } }));
    return;
  }

  const message = error instanceof Error ? error.message : String(error);
  console.error(`taskify: request failed: ${message}`);
  res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify({ error: { code: errorCodes.serverError, message: 'internal server error' } }));
}

function requireAdmin(principal: Principal): void {
  if (principal.role !== 'admin') {
    throw new AppError(403, errorCodes.forbidden, 'admin token required');
  }
}

function assertTaskRead(principal: Principal, taskId: string): void {
  if (principal.role === 'admin') return;
  if (principal.taskId === taskId) return;
  throw new AppError(403, errorCodes.forbidden, 'task token cannot access another task');
}

function methodNotAllowed(method: string, path: string): AppError {
  return new AppError(405, 'method_not_allowed', `method ${method} not allowed for ${path}`);
}

function isTruthy(value: string | null): boolean {
  return value === '1' || value === 'true' || value === 'yes';
}

function parseInteger(value: unknown, name: string, min: number, max: number): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new AppError(400, errorCodes.badRequest, `${name} must be an integer between ${min} and ${max}`);
  }
  return parsed;
}

function readLogFile(file: string, offset: number | undefined, tail: number): { data: Buffer; end: number; size: number } {
  if (!existsSync(file)) return { data: Buffer.alloc(0), end: 0, size: 0 };

  const size = statSync(file).size;
  const start = offset === undefined ? Math.max(0, size - tail) : Math.max(0, Math.min(offset, size));
  const length = size - start;
  if (length === 0) return { data: Buffer.alloc(0), end: size, size };

  const fd = openSync(file, 'r');
  try {
    const buffer = Buffer.alloc(length);
    readSync(fd, buffer, 0, length, start);
    return { data: buffer, end: size, size };
  } finally {
    closeSync(fd);
  }
}

function loadOrCreateToken(dir: string, provided: string | undefined): { token: string; created: boolean } {
  const file = tokenFile(dir);
  if (provided && provided.trim().length > 0) {
    writeFileSync(file, provided.trim(), { mode: 0o600 });
    return { token: provided.trim(), created: false };
  }

  if (existsSync(file)) {
    const existing = readFileSync(file, 'utf8').trim();
    if (existing) {
      try {
        chmodSync(file, 0o600);
      } catch {
        // 忽略权限调整失败。
      }
      return { token: existing, created: false };
    }
  }

  const token = newSecret();
  writeFileSync(file, token, { mode: 0o600 });
  return { token, created: true };
}

function taskApiHost(host: string): string {
  if (host === '0.0.0.0' || host === '::' || host === '::0') return '127.0.0.1';
  if (host === '::1') return '[::1]';
  return host;
}

function hostForUrl(host: string): string {
  return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
}
