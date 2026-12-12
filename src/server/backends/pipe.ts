import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import type { TaskMode } from '../../shared/types';
import { shellArgs, shellForPlatform, type Backend, type BackendHandle, type ExitInfo, type SpawnOptions } from './types';

/**
 * 降级 backend：无 TTY，stdout/stderr 合并。
 * 子进程放进独立进程组，便于 stop 时整组终止。
 */
export class PipeBackend implements Backend {
  async spawn(options: SpawnOptions): Promise<BackendHandle> {
    const file = options.shell ? shellForPlatform() : options.command[0];
    if (!file) throw new Error('empty command');
    const args = options.shell ? shellArgs(options.command) : options.command.slice(1);

    const child: ChildProcessWithoutNullStreams = spawn(file, args, {
      cwd: options.cwd,
      env: options.env,
      detached: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    child.stdin.on('error', () => {
      // 进程已退出时写入会 EPIPE，忽略。
    });

    return new PipeHandle(child);
  }
}

class PipeHandle implements BackendHandle {
  readonly pid: number | null;
  readonly mode: TaskMode = 'pipe';

  private dataCallback: ((chunk: Buffer) => void) | null = null;
  private exitCallback: ((info: ExitInfo) => void) | null = null;
  private errorCallback: ((error: Error) => void) | null = null;
  private readonly pendingData: Buffer[] = [];
  private pendingExit: ExitInfo | null = null;
  private pendingError: Error | null = null;
  private finished = false;

  constructor(private readonly child: ChildProcessWithoutNullStreams) {
    this.pid = child.pid ?? null;

    const onChunk = (chunk: Buffer): void => {
      if (this.dataCallback) this.dataCallback(chunk);
      else this.pendingData.push(chunk);
    };

    child.stdout.on('data', onChunk);
    child.stderr.on('data', onChunk);

    child.on('error', (error) => {
      if (this.finished) return;
      this.finished = true;
      if (this.errorCallback) this.errorCallback(error);
      else this.pendingError = error;
    });

    child.on('close', (code, signal) => {
      if (this.finished) return;
      this.finished = true;
      const info: ExitInfo = { exitCode: code, signal: signal ?? null };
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
    if (this.pendingError) {
      const error = this.pendingError;
      this.pendingError = null;
      callback(error);
    }
  }

  write(data: string): void {
    if (this.finished) return;
    this.child.stdin.write(data);
  }

  resize(): void {
    // pipe 模式没有 TTY 尺寸。
  }

  pause(): void {
    this.child.stdout.pause();
    this.child.stderr.pause();
  }

  resume(): void {
    this.child.stdout.resume();
    this.child.stderr.resume();
  }

  kill(signal: NodeJS.Signals): void {
    if (this.pid !== null) {
      try {
        process.kill(-this.pid, signal);
        return;
      } catch {
        // 进程组可能已不存在，回退到单进程。
      }
    }
    try {
      this.child.kill(signal);
    } catch {
      // 已退出。
    }
  }
}
