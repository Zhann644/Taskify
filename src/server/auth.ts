import { timingSafeEqual } from 'node:crypto';
import { sha256 } from '../shared/id';

export type Principal = { role: 'admin' } | { role: 'task'; taskId: string };

/**
 * 管理员 token 全量授权；任务 token 只能访问自身资源。
 * 任务 token 只存内存哈希，任务结束时回收。
 */
export class Auth {
  private readonly adminHash: Buffer;
  private readonly taskTokens = new Map<string, string>();

  constructor(adminToken: string) {
    this.adminHash = hashBuffer(adminToken);
  }

  authenticate(header: string | undefined): Principal | null {
    const token = parseBearer(header);
    if (!token) return null;

    if (timingSafeEqual(hashBuffer(token), this.adminHash)) {
      return { role: 'admin' };
    }

    const taskId = this.taskTokens.get(sha256(token));
    if (taskId) return { role: 'task', taskId };
    return null;
  }

  registerTaskToken(token: string, taskId: string): void {
    this.taskTokens.set(sha256(token), taskId);
  }

  revokeTaskToken(token: string): void {
    this.taskTokens.delete(sha256(token));
  }

  revokeTaskId(taskId: string): void {
    for (const [hash, id] of this.taskTokens) {
      if (id === taskId) this.taskTokens.delete(hash);
    }
  }
}

function hashBuffer(value: string): Buffer {
  return Buffer.from(sha256(value), 'hex');
}

function parseBearer(header: string | undefined): string | null {
  if (!header) return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match?.[1]?.trim() || null;
}
