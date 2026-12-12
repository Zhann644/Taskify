import { WebSocket, type RawData } from 'ws';
import type { ClientRequest, IncomingMessage } from 'node:http';
import { ApiError, ConnectionError, type ApiClient } from '../client/api';

export interface AttachOptions {
  readOnly: boolean;
  replayBytes: number;
}

interface ExitInfo {
  status?: string;
  exitCode?: number | null;
  signal?: string | null;
}

interface ServerMessage {
  type?: unknown;
  mode?: unknown;
  message?: unknown;
  status?: unknown;
  exitCode?: unknown;
  signal?: unknown;
}

/**
 * 接管任务终端：raw mode、二进制输入输出、resize、Ctrl-] detach。
 * detach 只关闭 WebSocket，不向任务发送任何信号。
 */
export async function attachTask(client: ApiClient, taskId: string, options: AttachOptions): Promise<void> {
  const url = new URL(`/v1/tasks/${encodeURIComponent(taskId)}/attach`, client.serverUrl);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.searchParams.set('replay', String(options.replayBytes));
  if (options.readOnly) url.searchParams.set('readonly', '1');

  const ws = new WebSocket(url, {
    headers: { authorization: `Bearer ${client.authToken}` },
  });
  ws.binaryType = 'nodebuffer';

  const isTTY = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  let raw = false;
  let finished = false;
  let failed = false;
  let detached = false;
  let exitInfo: ExitInfo | null = null;
  let connectionError: Error | null = null;

  const banner = (message: string): void => {
    process.stderr.write(`${message}\n`);
  };

  const sendResize = (): void => {
    if (options.readOnly || ws.readyState !== WebSocket.OPEN) return;
    const cols = process.stdout.columns ?? 120;
    const rows = process.stdout.rows ?? 30;
    try {
      ws.send(JSON.stringify({ type: 'resize', cols, rows }));
    } catch {
      // 关闭流程会清理。
    }
  };

  const detach = (): void => {
    if (finished) return;
    detached = true;
    try {
      ws.close(1000, 'detach');
    } catch {
      // 忽略。
    }
  };

  const onInput = (chunk: Buffer): void => {
    if (finished || options.readOnly) return;
    if (raw && chunk.length === 1 && chunk[0] === 0x1d) {
      detach();
      return;
    }
    if (ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(chunk, { binary: true });
      } catch {
        // 忽略。
      }
    }
  };

  const onSignal = (): void => detach();

  const onExit = (): void => {
    if (raw) {
      try {
        process.stdin.setRawMode(false);
      } catch {
        // 忽略。
      }
      raw = false;
    }
  };

  const cleanup = (): void => {
    if (raw) {
      try {
        process.stdin.setRawMode(false);
      } catch {
        // 忽略。
      }
      raw = false;
    }
    process.stdin.off('data', onInput);
    process.stdout.off('resize', sendResize);
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    process.off('exit', onExit);
    process.stdin.pause();
  };

  const finish = (): void => {
    if (finished) return;
    finished = true;
    cleanup();
  };

  await new Promise<void>((resolvePromise, rejectPromise) => {
    ws.on('open', () => {
      if (isTTY) {
        try {
          process.stdin.setRawMode(true);
          raw = true;
        } catch {
          raw = false;
        }
      }
      process.stdin.resume();
      process.stdin.on('data', onInput);
      process.stdout.on('resize', sendResize);
      process.once('SIGINT', onSignal);
      process.once('SIGTERM', onSignal);
      process.once('exit', onExit);
      sendResize();
    });

    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        process.stdout.write(rawToBuffer(data));
        return;
      }

      let message: ServerMessage;
      try {
        message = JSON.parse(rawToBuffer(data).toString('utf8')) as ServerMessage;
      } catch {
        return;
      }
      if (!message || typeof message !== 'object') return;

      if (message.type === 'hello') {
        const mode = typeof message.mode === 'string' ? message.mode : 'unknown';
        if (isTTY) {
          banner(`attached to ${taskId} (${mode})${options.readOnly ? ', read-only' : ''} — Ctrl-] to detach`);
        }
        sendResize();
      } else if (message.type === 'exit') {
        exitInfo = {
          status: typeof message.status === 'string' ? message.status : undefined,
          exitCode: typeof message.exitCode === 'number' ? message.exitCode : null,
          signal: typeof message.signal === 'string' ? message.signal : null,
        };
      } else if (message.type === 'error') {
        banner(`attach: ${String(message.message ?? 'unknown error')}`);
      }
    });

    ws.on('unexpected-response', (_req: ClientRequest, response: IncomingMessage) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => {
        body += chunk;
      });
      response.on('end', () => {
        let message = `${response.statusCode ?? 0} ${response.statusMessage ?? ''}`.trim();
        try {
          const parsed = JSON.parse(body) as { error?: { message?: string } };
          if (parsed.error?.message) message = parsed.error.message;
        } catch {
          // 保留 HTTP 状态文本。
        }
        failed = true;
        finish();
        ws.terminate();
        rejectPromise(new ApiError(response.statusCode ?? 500, 'attach_failed', message));
      });
    });

    ws.on('error', (error) => {
      connectionError = error;
    });

    ws.on('close', () => {
      finish();
      if (failed) return;
      if (connectionError) {
        rejectPromise(new ConnectionError(client.serverUrl, `attach failed: ${connectionError.message}`));
        return;
      }
      if (exitInfo) {
        const parts = [`task ${taskId} ${exitInfo.status ?? 'exited'}`];
        if (typeof exitInfo.exitCode === 'number') parts.push(`exit=${exitInfo.exitCode}`);
        if (exitInfo.signal) parts.push(`signal=${exitInfo.signal}`);
        banner(parts.join(' '));
      } else if (detached) {
        banner(`detached from ${taskId} (task still running)`);
      } else {
        banner(`connection to ${taskId} closed`);
      }
      resolvePromise();
    });
  });
}

function rawToBuffer(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
}
