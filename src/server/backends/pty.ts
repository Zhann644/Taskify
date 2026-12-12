import { constants as osConstants } from 'node:os';
import type { TaskMode } from '../../shared/types';
import { shellArgs, shellForPlatform, type Backend, type BackendHandle, type ExitInfo, type SpawnOptions } from './types';

type PtyModule = typeof import('@homebridge/node-pty-prebuilt-multiarch');
type PtyProcess = import('@homebridge/node-pty-prebuilt-multiarch').IPty;

let ptyModulePromise: Promise<PtyModule> | null = null;

function loadPty(): Promise<PtyModule> {
  ptyModulePromise ??= import('@homebridge/node-pty-prebuilt-multiarch');
  return ptyModulePromise;
}

const SIGNAL_NAMES = new Map<number, string>(
  Object.entries(osConstants.signals).map(([name, number]) => [number as number, name]),
);

function signalName(signal: number | undefined): string | null {
  if (signal === undefined) return null;
  return SIGNAL_NAMES.get(signal) ?? `SIG${signal}`;
}

function stringEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (typeof value === 'string') out[key] = value;
  }
  return out;
}

/**
 * 真实 PTY backend：保留 TTY 语义，支持交互、resize 与终端信号。
 */
export class PtyBackend implements Backend {
  async spawn(options: SpawnOptions): Promise<BackendHandle> {
    const pty = await loadPty();
    const file = options.shell ? shellForPlatform() : options.command[0];
    if (!file) throw new Error('empty command');
    const args = options.shell ? shellArgs(options.command) : options.command.slice(1);

    const proc = pty.spawn(file, args, {
      name: 'xterm-256color',
      cols: options.cols,
      rows: options.rows,
      cwd: options.cwd,
      env: stringEnv(options.env),
    });

    return new PtyHandle(proc);
  }
}

class PtyHandle implements BackendHandle {
  readonly pid: number | null;
  readonly mode: TaskMode = 'pty';

  private dataCallback: ((chunk: Buffer) => void) | null = null;
  private exitCallback: ((info: ExitInfo) => void) | null = null;
  private errorCallback: ((error: Error) => void) | null = null;
  private readonly pendingData: Buffer[] = [];
  private pendingExit: ExitInfo | null = null;
  private finished = false;

  constructor(private readonly proc: PtyProcess) {
    this.pid = proc.pid;

    proc.onData((data) => {
      const chunk = Buffer.from(data, 'utf8');
      if (this.dataCallback) this.dataCallback(chunk);
      else this.pendingData.push(chunk);
    });

    proc.onExit(({ exitCode, signal }) => {
      if (this.finished) return;
      this.finished = true;
      const info: ExitInfo = { exitCode, signal: signalName(signal) };
      if (this.exitCallback) this.exitCallback(info);
      else this.pendingExit = info;
    });
  }

  onData(callback: (chunk: Buffer) => void): void {
    this.dataCallback = callback;
    for (const chunk of this.pendingData.splice(0)) callback(chunk);
  }

  onExit(callback: (info: ExitInfo) => void): void {
    this.exitCallback = callback;
    if (this.pendingExit) {
      const info = this.pendingExit;
      this.pendingExit = null;
      callback(info);
    }
  }

  onError(callback: (error: Error) => void): void {
    this.errorCallback = callback;
  }

  write(data: string): void {
    if (this.finished) return;
    this.proc.write(data);
  }

  resize(cols: number, rows: number): void {
    if (this.finished) return;
    this.proc.resize(cols, rows);
  }

  pause(): void {
    this.proc.pause();
  }

  resume(): void {
    this.proc.resume();
  }

  kill(signal: NodeJS.Signals): void {
    if (this.pid !== null) {
      try {
        process.kill(-this.pid, signal);
        return;
      } catch {
        // 回退到单进程。
      }
    }
    try {
      this.proc.kill(signal);
    } catch {
      // 已退出。
    }
  }
}

/** 启动时探测真实 PTY 是否可用（受限容器里 forkpty 会失败）。 */
export async function probePtyAvailable(): Promise<boolean> {
  try {
    const pty = await loadPty();
    const file = process.platform === 'win32' ? (process.env.COMSPEC ?? 'cmd.exe') : '/bin/true';
    const proc = pty.spawn(file, [], {
      name: 'xterm-256color',
      cols: 80,
      rows: 24,
      cwd: process.cwd(),
      env: stringEnv(process.env),
    });

    return await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        try {
          proc.kill();
        } catch {
          // 忽略。
        }
        resolve(false);
      }, 2000);
      timer.unref?.();

      let settled = false;
      const finish = (value: boolean): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      };

      proc.onExit(() => finish(true));
      // node-pty 的 spawn 失败会同步抛错；异步阶段的错误用超时兜底。
    });
  } catch {
    return false;
  }
}
