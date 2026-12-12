/** 按字节裁剪的环形缓冲，用于 attach 重连回放。 */
export class RingBuffer {
  private chunks: Buffer[] = [];
  private total = 0;

  constructor(private readonly maxBytes: number) {
    if (!Number.isFinite(maxBytes) || maxBytes <= 0) {
      throw new Error('maxBytes must be a positive number');
    }
  }

  get size(): number {
    return this.total;
  }

  push(chunk: Buffer | string): void {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    if (buf.length === 0) return;
    this.chunks.push(buf);
    this.total += buf.length;
    this.trim();
  }

  /** 返回最后 limit 字节；limit 省略时返回全部。 */
  toBuffer(limit = this.total): Buffer {
    if (limit <= 0 || this.total === 0) return Buffer.alloc(0);
    if (limit >= this.total) return Buffer.concat(this.chunks, this.total);
    const parts: Buffer[] = [];
    let remaining = limit;
    for (let i = this.chunks.length - 1; i >= 0 && remaining > 0; i -= 1) {
      const chunk = this.chunks[i];
      if (!chunk) continue;
      if (chunk.length <= remaining) {
        parts.push(chunk);
        remaining -= chunk.length;
      } else {
        parts.push(chunk.subarray(chunk.length - remaining));
        remaining = 0;
      }
    }
    return Buffer.concat(parts.reverse(), limit);
  }

  clear(): void {
    this.chunks = [];
    this.total = 0;
  }

  private trim(): void {
    while (this.total > this.maxBytes && this.chunks.length > 0) {
      const first = this.chunks[0];
      if (!first) break;
      const overflow = this.total - this.maxBytes;
      if (first.length <= overflow) {
        this.chunks.shift();
        this.total -= first.length;
      } else {
        this.chunks[0] = first.subarray(overflow);
        this.total -= overflow;
      }
    }
  }
}
