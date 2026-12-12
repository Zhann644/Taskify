import { isTerminalStatus } from '../shared/protocol';
import type { CreateTaskRequest, FsListing, ServerInfo, Task, TaskStateUpdate } from '../shared/types';
import type { UnitDetail, UnitSummary } from '../shared/units';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export class ConnectionError extends Error {
  constructor(
    readonly url: string,
    message: string,
  ) {
    super(message);
    this.name = 'ConnectionError';
  }
}

export interface LogChunk {
  data: Buffer;
  offset: number;
  size: number;
}

export interface SseEvent {
  type: string;
  id: number | null;
  data: unknown;
}

export interface ListTasksQuery {
  all?: boolean;
  status?: string;
  updatedSince?: string;
}

export interface StreamEventsOptions {
  task?: string;
  types?: string[];
  lastEventId?: number;
  signal?: AbortSignal;
}

const REQUEST_TIMEOUT_MS = 30_000;

export class ApiClient {
  readonly url: string;
  private readonly token: string;

  constructor(server: { url: string; token: string }) {
    this.url = server.url.replace(/\/+$/, '');
    this.token = server.token;
  }

  get serverUrl(): string {
    return this.url;
  }

  get authToken(): string {
    return this.token;
  }

  async info(): Promise<ServerInfo> {
    return this.request<ServerInfo>('GET', '/v1/info');
  }

  async listUnits(): Promise<UnitSummary[]> {
    const response = await this.request<{ units: UnitSummary[] }>('GET', '/v1/units');
    return response.units;
  }

  async getUnit(name: string): Promise<UnitDetail> {
    const response = await this.request<{ unit: UnitDetail }>('GET', `/v1/units/${encodeURIComponent(name)}`);
    return response.unit;
  }

  async listDirectories(path?: string | null, hidden = false): Promise<FsListing> {
    const params = new URLSearchParams();
    if (path) params.set('path', path);
    if (hidden) params.set('hidden', '1');
    const suffix = params.size > 0 ? `?${params.toString()}` : '';
    return this.request<FsListing>('GET', `/v1/fs${suffix}`);
  }

  async createDirectory(input: { parent: string; name: string } | { path: string }): Promise<string> {
    const response = await this.request<{ path: string }>('POST', '/v1/fs/mkdir', input);
    return response.path;
  }

  async listTasks(query: ListTasksQuery = {}): Promise<Task[]> {
    const params = new URLSearchParams();
    if (query.all) params.set('all', '1');
    if (query.status) params.set('status', query.status);
    if (query.updatedSince) params.set('updatedSince', query.updatedSince);
    const suffix = params.size > 0 ? `?${params.toString()}` : '';
    const response = await this.request<{ tasks: Task[] }>('GET', `/v1/tasks${suffix}`);
    return response.tasks;
  }

  async createTask(request: CreateTaskRequest): Promise<Task> {
    return this.request<Task>('POST', '/v1/tasks', request);
  }

  async getTask(id: string): Promise<Task> {
    return this.request<Task>('GET', `/v1/tasks/${encodeURIComponent(id)}`);
  }

  async updateState(id: string, update: TaskStateUpdate): Promise<Task> {
    return this.request<Task>('POST', `/v1/tasks/${encodeURIComponent(id)}/state`, update);
  }

  async deleteTask(id: string, force = false): Promise<void> {
    await this.request('DELETE', `/v1/tasks/${encodeURIComponent(id)}${force ? '?force=1' : ''}`);
  }

  async input(id: string, data: string, enter = false): Promise<number> {
    const response = await this.request<{ bytes: number }>('POST', `/v1/tasks/${encodeURIComponent(id)}/input`, {
      data,
      enter,
    });
    return response.bytes;
  }

  async resize(id: string, cols: number, rows: number): Promise<void> {
    await this.request('POST', `/v1/tasks/${encodeURIComponent(id)}/resize`, { cols, rows });
  }

  async signal(id: string, signal: string, escalate = true): Promise<Task> {
    return this.request<Task>('POST', `/v1/tasks/${encodeURIComponent(id)}/signal`, { signal, escalate });
  }

  async ackTask(id: string): Promise<void> {
    await this.request('POST', `/v1/tasks/${encodeURIComponent(id)}/ack`);
  }

  async shutdown(): Promise<void> {
    await this.request('POST', '/v1/admin/shutdown');
  }

  async getLogs(id: string, options: { tail?: number; offset?: number } = {}): Promise<LogChunk> {
    const params = new URLSearchParams();
    if (options.tail !== undefined) params.set('tail', String(options.tail));
    if (options.offset !== undefined) params.set('offset', String(options.offset));
    const suffix = params.size > 0 ? `?${params.toString()}` : '';
    const response = await this.fetchResponse(`/v1/tasks/${encodeURIComponent(id)}/logs${suffix}`, {
      headers: { authorization: `Bearer ${this.token}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const data = Buffer.from(await response.arrayBuffer());
    return {
      data,
      offset: Number(response.headers.get('x-taskify-offset') ?? 0),
      size: Number(response.headers.get('x-taskify-size') ?? 0),
    };
  }

  /**
   * 轮询任务日志直到匹配 pattern，用于等待 sudo 提示等场景。
   * 只读取最后 256 KiB，避免每次拉取整个日志。
   */
  async waitForOutput(id: string, pattern: RegExp, timeoutMs = 30_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const chunk = await this.getLogs(id, { tail: 256 * 1024 });
      if (pattern.test(chunk.data.toString('utf8'))) return;

      const task = await this.getTask(id);
      if (isTerminalStatus(task.status)) {
        throw new Error(`task ${id} is ${task.status} before output matched /${pattern.source}/`);
      }
      if (Date.now() >= deadline) {
        throw new Error(`timed out waiting for task ${id} output to match /${pattern.source}/`);
      }
      await sleep(150);
    }
  }

  async *streamEvents(options: StreamEventsOptions = {}): AsyncGenerator<SseEvent, void, unknown> {
    const params = new URLSearchParams();
    if (options.task) params.set('task', options.task);
    if (options.types && options.types.length > 0) params.set('types', options.types.join(','));
    const suffix = params.size > 0 ? `?${params.toString()}` : '';
    const headers: Record<string, string> = {
      authorization: `Bearer ${this.token}`,
      accept: 'text/event-stream',
    };
    if (options.lastEventId !== undefined && options.lastEventId > 0) {
      headers['last-event-id'] = String(options.lastEventId);
    }

    const response = await this.fetchResponse(`/v1/events${suffix}`, {
      headers,
      signal: options.signal,
    });
    if (!response.body) throw new ConnectionError(this.url, 'server returned an empty event stream');

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true });

      let separator = buffer.indexOf('\n\n');
      while (separator >= 0) {
        const block = buffer.slice(0, separator);
        buffer = buffer.slice(separator + 2);
        const event = parseSseBlock(block);
        if (event) yield event;
        separator = buffer.indexOf('\n\n');
      }
    }
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await this.fetchResponse(path, {
      method,
      headers: {
        authorization: `Bearer ${this.token}`,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    const text = await response.text();
    if (text.length === 0) return undefined as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      return text as unknown as T;
    }
  }

  private async fetchResponse(path: string, init: RequestInit): Promise<Response> {
    let response: Response;
    try {
      response = await fetch(`${this.url}${path}`, init);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new ConnectionError(this.url, `cannot reach ${this.url}: ${message}`);
    }

    if (!response.ok) {
      const parsed = await parseErrorResponse(response);
      throw new ApiError(response.status, parsed.code, parsed.message);
    }
    return response;
  }
}

async function parseErrorResponse(response: Response): Promise<{ code: string; message: string }> {
  let code = `http_${response.status}`;
  let message = `${response.status} ${response.statusText}`;
  try {
    const body = (await response.json()) as { error?: { code?: string; message?: string } };
    if (body.error?.code) code = body.error.code;
    if (body.error?.message) message = body.error.message;
  } catch {
    // 保留默认信息。
  }
  return { code, message };
}

function parseSseBlock(block: string): SseEvent | null {
  const lines = block.split('\n');
  let type = 'message';
  let id: number | null = null;
  const dataLines: string[] = [];

  for (const line of lines) {
    if (line.startsWith(':')) continue;
    const separator = line.indexOf(':');
    if (separator < 0) continue;
    const field = line.slice(0, separator);
    const value = line.slice(separator + 1).replace(/^ /, '');
    if (field === 'event') type = value;
    else if (field === 'id') {
      const parsed = Number(value);
      id = Number.isFinite(parsed) ? parsed : null;
    } else if (field === 'data') dataLines.push(value);
  }

  if (dataLines.length === 0) return null;
  const raw = dataLines.join('\n');
  let data: unknown = raw;
  try {
    data = JSON.parse(raw);
  } catch {
    // 非 JSON 事件数据按字符串处理。
  }
  return { type, id, data };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
