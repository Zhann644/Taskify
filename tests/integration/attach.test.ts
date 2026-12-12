import { once } from 'node:events';
import { WebSocket, type RawData } from 'ws';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ApiClient } from '../../src/client/api';
import { createTaskifyServer, type TaskifyServer } from '../../src/server/server';
import { makeTempDir, removeTempDir, waitFor } from '../helpers';

interface Frame {
  binary: boolean;
  type: string;
  data?: Record<string, unknown>;
  text?: string;
}

interface Collector {
  frames: Frame[];
  output: () => string;
}

function collect(ws: WebSocket): Collector {
  const frames: Frame[] = [];
  let output = '';
  ws.on('message', (data, isBinary) => {
    const buffer = rawToBuffer(data);
    if (isBinary) {
      output += buffer.toString('utf8');
      frames.push({ binary: true, type: 'binary', text: output });
      return;
    }
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(buffer.toString('utf8')) as Record<string, unknown>;
    } catch {
      // 保留空对象。
    }
    frames.push({ binary: false, type: String(parsed.type ?? 'unknown'), data: parsed });
  });
  return { frames, output: () => output };
}

function attachSocket(server: TaskifyServer, taskId: string, readonly = false): WebSocket {
  const url = new URL(server.url);
  url.protocol = 'ws:';
  url.pathname = `/v1/tasks/${taskId}/attach`;
  url.searchParams.set('replay', '65536');
  if (readonly) url.searchParams.set('readonly', '1');
  return new WebSocket(url, {
    headers: { authorization: `Bearer ${server.token}` },
  });
}

async function waitForFrame(
  collector: Collector,
  predicate: (frame: Frame) => boolean,
  timeoutMs = 5000,
): Promise<Frame> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const frame = collector.frames.find(predicate);
    if (frame) return frame;
    if (Date.now() > deadline) throw new Error('timed out waiting for websocket frame');
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 20));
  }
}

function rawToBuffer(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
}

describe('attach over WebSocket', () => {
  let dir: string;
  let server: TaskifyServer;
  let client: ApiClient;

  beforeEach(async () => {
    dir = makeTempDir();
    server = await createTaskifyServer({ stateDir: dir, host: '127.0.0.1', port: 0, pty: false });
    client = new ApiClient({ url: server.url, token: server.token });
  }, 20_000);

  afterEach(async () => {
    await server.close();
    removeTempDir(dir);
  }, 20_000);

  it('replays buffered output and forwards binary input', async () => {
    const task = await client.createTask({
      name: 'attach-input',
      command: ['sh', '-c', 'printf "READY:"; read x; echo "GOT:$x"; sleep 0.2'],
    });
    const ws = attachSocket(server, task.id);
    const collector = collect(ws);

    try {
      await once(ws, 'open');
      const hello = await waitForFrame(collector, (frame) => frame.type === 'hello');
      expect(hello.data).toMatchObject({ type: 'hello', id: task.id, mode: 'pipe' });

      await waitForFrame(collector, (frame) => frame.binary && (frame.text ?? '').includes('READY:'));
      ws.send(Buffer.from('hello\n'), { binary: true });

      const got = await waitForFrame(collector, (frame) => frame.binary && (frame.text ?? '').includes('GOT:hello'));
      expect(got.text).toContain('GOT:hello');

      const exit = await waitForFrame(collector, (frame) => frame.type === 'exit');
      expect(exit.data).toMatchObject({ type: 'exit', status: 'exited', exitCode: 0 });
    } finally {
      ws.close();
    }
  });

  it('applies resize frames and detaching does not stop the task', async () => {
    const task = await client.createTask({ name: 'attach-resize', command: ['sh', '-c', 'sleep 5'] });
    const ws = attachSocket(server, task.id);
    const collector = collect(ws);

    try {
      await once(ws, 'open');
      await waitForFrame(collector, (frame) => frame.type === 'hello');

      ws.send(JSON.stringify({ type: 'resize', cols: 99, rows: 33 }));
      const resized = await waitFor(
        () => client.getTask(task.id),
        (value) => value.cols === 99 && value.rows === 33,
      );
      expect(resized.cols).toBe(99);
      expect(resized.rows).toBe(33);

      ws.close();
      if (ws.readyState !== WebSocket.CLOSED) await once(ws, 'close');
      expect((await client.getTask(task.id)).status).toBe('running');
    } finally {
      ws.terminate();
      await client.signal(task.id, 'SIGTERM', true);
      await waitFor(() => client.getTask(task.id), (value) => value.status !== 'running');
    }
  });

  it('honors readonly attach and ignores resize/input controls', async () => {
    const task = await client.createTask({ name: 'attach-readonly', command: ['sh', '-c', 'sleep 5'] });
    const ws = attachSocket(server, task.id, true);
    const collector = collect(ws);

    try {
      await once(ws, 'open');
      const hello = await waitForFrame(collector, (frame) => frame.type === 'hello');
      expect(hello.data).toMatchObject({ type: 'hello', readonly: true });

      ws.send(JSON.stringify({ type: 'resize', cols: 99, rows: 33 }));
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 100));
      const current = await client.getTask(task.id);
      expect(current.cols).toBe(120);
      expect(current.rows).toBe(30);
    } finally {
      ws.terminate();
      await client.signal(task.id, 'SIGTERM', true);
      await waitFor(() => client.getTask(task.id), (value) => value.status !== 'running');
    }
  });

  it('rejects attaching to a finished task', async () => {
    const task = await client.createTask({ name: 'attach-finished', command: ['sh', '-c', 'true'] });
    await waitFor(() => client.getTask(task.id), (value) => value.status !== 'running');

    const ws = attachSocket(server, task.id);
    const status = await new Promise<number>((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => rejectPromise(new Error('timed out waiting for rejection')), 5000);
      ws.on('unexpected-response', (_request, response) => {
        clearTimeout(timer);
        resolvePromise(response.statusCode ?? 0);
        response.resume();
        ws.terminate();
      });
      ws.on('open', () => {
        clearTimeout(timer);
        ws.terminate();
        rejectPromise(new Error('expected attach to be rejected'));
      });
      ws.on('error', () => {
        // 拒绝路径也会触发 error，忽略。
      });
    });

    expect(status).toBe(409);
  });
});
