import { createWriteStream, existsSync, mkdirSync, renameSync, statSync, unlinkSync, type WriteStream } from 'node:fs';
import { dirname } from 'node:path';

/**
 * 任务日志写入器：追加写、按大小轮转、写入背压时暂停 backend。
 */
export class LogWriter {
  private stream: WriteStream;
  private bytes: number;
  private closed = false;
  private rotating = false;
  private readonly pending: Buffer[] = [];
  private drainPending = false;
  private pauseCb: (() => void) | null = null;
  private resumeCb: (() => void) | null = null;
  private closePromise: Promise<void> | null = null;
  private resolveClose: (() => void) | null = null;

  constructor(
    private readonly file: string,
    private readonly maxBytes: number,
  ) {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    this.bytes = existsSync(file) ? statSync(file).size : 0;
    this.stream = createWriteStream(file, { flags: 'a', mode: 0o600 });
  }

  onBackpressure(pause: () => void, resume: () => void): void {
    this.pauseCb = pause;
    this.resumeCb = resume;
  }

  get size(): number {
    return this.bytes;
  }

  write(chunk: Buffer): void {
    if (this.closed || chunk.length === 0) return;

    if (this.rotating) {
      this.pending.push(chunk);
      return;
    }

    this.bytes += chunk.length;
    this.writeInternal(chunk);

    if (this.bytes >= this.maxBytes) this.rotate();
  }

  close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.closed = true;
    this.closePromise = new Promise<void>((resolve) => {
      this.resolveClose = resolve;
      this.stream.end(() => resolve());
      this.stream.once('error', () => resolve());
    });
    return this.closePromise;
  }

  private writeInternal(chunk: Buffer): void {
    const ok = this.stream.write(chunk);
    if (!ok && !this.drainPending) {
      this.drainPending = true;
      this.pauseCb?.();
      this.stream.once('drain', () => {
        this.drainPending = false;
        this.resumeCb?.();
      });
    }
  }

  private rotate(): void {
    if (this.rotating) return;
    this.rotating = true;

    const oldStream = this.stream;
    oldStream.end(() => {
      const rotated = `${this.file}.1`;
      try {
        if (existsSync(rotated)) unlinkSync(rotated);
        renameSync(this.file, rotated);
      } catch {
        // 轮转失败不应影响任务输出；继续写原文件。
      }
      this.stream = createWriteStream(this.file, { flags: 'a', mode: 0o600 });
      this.bytes = 0;
      this.rotating = false;
      for (const chunk of this.pending.splice(0)) {
        this.bytes += chunk.length;
        this.writeInternal(chunk);
      }
      if (this.closed) {
        this.stream.end(() => this.resolveClose?.());
      }
    });
  }
}
