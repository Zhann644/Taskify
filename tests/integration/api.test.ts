import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ApiClient, type SseEvent } from '../../src/client/api';
import { createTaskifyServer, type TaskifyServer } from '../../src/server/server';
import type { Task } from '../../src/shared/types';
import { makeTempDir, removeTempDir, waitFor } from '../helpers';

const SELF_UPDATE_SCRIPT = [
  '(async () => {',
  '  const base = process.env.TASKIFY_API_URL;',
  '  const id = process.env.TASKIFY_TASK_ID;',
  '  const token = process.env.TASKIFY_TASK_TOKEN;',
  '  const headers = { authorization: "Bearer " + token, "content-type": "application/json" };',
  '  const list = await fetch(base + "/v1/tasks", { headers });',
  '  if (list.status !== 403) { console.error("expected list 403, got " + list.status); process.exit(1); }',
  '  const response = await fetch(base + "/v1/tasks/" + id + "/state", {',
  '    method: "POST",',
  '    headers,',
  '    body: JSON.stringify({ state: "building", progress: 42, message: "from task", data: { stage: "compile" } }),',
  '  });',
  '  if (!response.ok) { console.error("update status " + response.status + ": " + (await response.text())); process.exit(2); }',
  '  const updated = await response.json();',
  '  console.log("updated " + updated.state + " " + updated.progress);',
  '})().catch((error) => { console.error(error); process.exit(1); });',
].join('\n');

describe('taskify HTTP API', () => {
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

  it('reports server info without PTY in this environment', async () => {
    const info = await client.info();
    expect(info.ptyAvailable).toBe(false);
    expect(info.eventSeq).toBeGreaterThan(0);
    expect(info.taskCounts.running).toBe(0);
    expect(info.instanceId).toBe(server.bus.instanceId);
  });

  it('creates a task, captures merged output and returns its exit code', async () => {
    const task = await client.createTask({
      name: 'echo-test',
      command: ['sh', '-c', 'echo out; echo err >&2; exit 3'],
    });
    expect(task.id).toMatch(/^\d+$/);
    expect(task.mode).toBe('pipe');

    const done = await waitFor(
      () => client.getTask(task.id),
      (value) => value.status !== 'running',
    );
    expect(done.status).toBe('failed');
    expect(done.exitCode).toBe(3);

    const log = await waitFor(
      () => client.getLogs(task.id, { tail: 64 * 1024 }),
      (value) => value.data.toString().includes('out') && value.data.toString().includes('err'),
    );
    expect(log.data.toString()).toContain('out');
    expect(log.data.toString()).toContain('err');
    expect(log.size).toBeGreaterThan(0);
  });

  it('lets a task update its own state with the injected task token', async () => {
    const task = await client.createTask({
      name: 'self-update',
      command: [process.execPath, '-e', SELF_UPDATE_SCRIPT],
    });

    const done = await waitFor(
      () => client.getTask(task.id),
      (value) => value.status !== 'running',
    );
    expect(done.status).toBe('exited');
    expect(done.exitCode).toBe(0);
    expect(done.state).toBe('building');
    expect(done.progress).toBe(42);
    expect(done.message).toBe('from task');
    expect(done.data).toEqual({ stage: 'compile' });
    expect(done.revision).toBeGreaterThanOrEqual(1);

    const log = await waitFor(
      () => client.getLogs(task.id, { tail: 64 * 1024 }),
      (value) => value.data.toString().includes('updated building 42'),
    );
    expect(log.data.toString()).toContain('updated building 42');
  });

  it('streams state updates over SSE and supports replay', async () => {
    const task = await client.createTask({ name: 'sse', command: ['sh', '-c', 'sleep 5'] });
    const before = server.bus.currentSeq;
    await client.updateState(task.id, { state: 'waiting', progress: 25, message: 'hold' });

    const controller = new AbortController();
    const iterator = client.streamEvents({ task: task.id, lastEventId: before, signal: controller.signal });

    try {
      const first = await iterator.next();
      expect(first.done).toBe(false);
      expect(first.value?.type).toBe('task.state_updated');
      expect(first.value?.id).toBeGreaterThan(0);
      expect(first.value?.data).toMatchObject({
        type: 'task.state_updated',
        taskId: task.id,
        data: { state: 'waiting', progress: 25, message: 'hold' },
      });
    } finally {
      controller.abort();
      await iterator.return?.(undefined).catch(() => undefined);
    }

    await client.signal(task.id, 'SIGTERM', true);
    const done = await waitFor(() => client.getTask(task.id), (value) => value.status !== 'running');
    expect(done.status).toBe('killed');
    expect(done.signal).toBe('SIGTERM');
  });

  it('replays recent events to a fresh subscriber', async () => {
    const task = await client.createTask({ name: 'replay', command: ['sh', '-c', 'sleep 5'] });
    await client.updateState(task.id, { state: 'building', progress: 10 });

    const controller = new AbortController();
    const seen: SseEvent[] = [];
    try {
      for await (const event of client.streamEvents({ task: task.id, signal: controller.signal })) {
        seen.push(event);
        if (event.type === 'task.state_updated') break;
      }
    } finally {
      controller.abort();
    }

    const types = seen.map((event) => event.type);
    expect(types).toContain('task.created');
    expect(types).toContain('task.started');
    expect(types).toContain('task.state_updated');

    await client.signal(task.id, 'SIGTERM', true);
    await waitFor(() => client.getTask(task.id), (value) => value.status !== 'running');
  });

  it('rejects bad tokens and invalid requests', async () => {
    const unauthorized = new ApiClient({ url: server.url, token: 'wrong' });
    await expect(unauthorized.info()).rejects.toMatchObject({ status: 401, code: 'unauthorized' });

    await expect(
      client.createTask({ command: ['true'], cwd: '/definitely/not/here' }),
    ).rejects.toMatchObject({ status: 400, code: 'bad_request' });

    await expect(client.createTask({ command: [] })).rejects.toMatchObject({ status: 400 });
  });

  it('stops a task and marks it killed', async () => {
    const task = await client.createTask({ name: 'stopper', command: ['sh', '-c', 'sleep 10'] });
    await client.signal(task.id, 'SIGTERM', true);

    const done = await waitFor(() => client.getTask(task.id), (value) => value.status !== 'running');
    expect(done.status).toBe('killed');
    expect(done.signal).toBe('SIGTERM');
    expect(done.exitCode).toBeNull();
  });

  it('applies timeouts', async () => {
    const task = await client.createTask({ name: 'timeout', command: ['sh', '-c', 'sleep 10'], timeoutMs: 200 });
    const done = await waitFor(() => client.getTask(task.id), (value) => value.status !== 'running');
    expect(done.status).toBe('killed');
    expect(done.message).toContain('timed out');
  });

  it('injects TASKIFY marker with the task id', async () => {
    const task = await client.createTask({
      name: 'taskify-marker',
      command: ['sh', '-c', 'echo "TASKIFY=$TASKIFY ID=$TASKIFY_TASK_ID"; test "$TASKIFY" = "$TASKIFY_TASK_ID"'],
    });

    const done = await waitFor(() => client.getTask(task.id), (value) => value.status !== 'running');
    expect(done.status).toBe('exited');
    expect(done.exitCode).toBe(0);

    const log = await waitFor(
      () => client.getLogs(task.id, { tail: 64 * 1024 }),
      (value) => value.data.toString().includes(`TASKIFY=${task.id} ID=${task.id}`),
    );
    expect(log.data.toString()).toContain(`TASKIFY=${task.id} ID=${task.id}`);
  });

  it('waits for output before sending input', async () => {
    const task = await client.createTask({
      name: 'wait-output',
      command: ['sh', '-c', 'sleep 0.2; printf "PASSWORD:"; read x; echo "GOT:$x"'],
    });

    await client.waitForOutput(task.id, /PASSWORD:/, 3000);
    await client.input(task.id, 'secret', true);

    const done = await waitFor(() => client.getTask(task.id), (value) => value.status !== 'running');
    expect(done.status).toBe('exited');
    expect(done.exitCode).toBe(0);
    const log = await waitFor(
      () => client.getLogs(task.id, { tail: 64 * 1024 }),
      (value) => value.data.toString().includes('GOT:secret'),
    );
    expect(log.data.toString()).toContain('GOT:secret');
  });

  it('sends enter as LF for pipe backend input', async () => {
    const task = await client.createTask({
      name: 'pipe-input',
      command: ['sh', '-c', 'read x; echo "GOT:$x"'],
    });
    await client.input(task.id, 'hello', true);

    const done = await waitFor(() => client.getTask(task.id), (value) => value.status !== 'running');
    expect(done.status).toBe('exited');
    expect(done.exitCode).toBe(0);

    const log = await waitFor(
      () => client.getLogs(task.id, { tail: 64 * 1024 }),
      (value) => value.data.toString().includes('GOT:hello'),
    );
    expect(log.data.toString()).toContain('GOT:hello');
  });

  it('removes finished tasks and their logs', async () => {
    const task = await client.createTask({ name: 'remove-me', command: ['sh', '-c', 'echo bye'] });
    await waitFor(() => client.getTask(task.id), (value) => value.status !== 'running');

    await client.deleteTask(task.id);
    await expect(client.getTask(task.id)).rejects.toMatchObject({ status: 404, code: 'not_found' });
  });

  it('keeps finished results until acknowledged and emits ack events', async () => {
    const task = await client.createTask({ name: 'keep-me', command: ['sh', '-c', 'echo result; exit 7'] });
    const done = await waitFor(() => client.getTask(task.id), (value) => value.status !== 'running');
    expect(done.status).toBe('failed');
    expect(done.exitCode).toBe(7);

    const listed = await client.listTasks({ all: true });
    expect(listed.map((item) => item.id)).toContain(task.id);

    const log = await waitFor(
      () => client.getLogs(task.id, { tail: 64 * 1024 }),
      (value) => value.data.toString().includes('result'),
    );
    expect(log.data.toString()).toContain('result');

    const before = server.bus.currentSeq;
    await client.ackTask(task.id);

    await expect(client.getTask(task.id)).rejects.toMatchObject({ status: 404, code: 'not_found' });
    expect((await client.listTasks({ all: true })).map((item) => item.id)).not.toContain(task.id);

    const eventTypes = server.bus.replayAfter(before).events.map((event) => event.type);
    expect(eventTypes).toContain('task.acknowledged');
    expect(eventTypes).toContain('task.removed');
  });

  it('refuses to acknowledge a running task', async () => {
    const task = await client.createTask({ name: 'running-ack', command: ['sh', '-c', 'sleep 5'] });

    await expect(client.ackTask(task.id)).rejects.toMatchObject({ status: 409, code: 'conflict' });
    expect((await client.getTask(task.id)).status).toBe('running');

    await client.signal(task.id, 'SIGTERM', true);
    await waitFor(() => client.getTask(task.id), (value) => value.status !== 'running');
  });

  it('filters task lists by status and updatedSince', async () => {
    const task = await client.createTask({ name: 'filter', command: ['sh', '-c', 'sleep 5'] });
    await client.updateState(task.id, { state: 'filtering' });

    const running = await client.listTasks({ status: 'running' });
    expect(running.map((item: Task) => item.id)).toContain(task.id);

    const since = new Date(Date.now() - 1000).toISOString();
    const updated = await client.listTasks({ all: true, updatedSince: since });
    expect(updated.map((item) => item.id)).toContain(task.id);

    await client.signal(task.id, 'SIGTERM', true);
    await waitFor(() => client.getTask(task.id), (value) => value.status !== 'running');
  });
});
