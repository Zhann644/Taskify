import { createHash, randomBytes } from 'node:crypto';

/** 32 字节随机 secret，base64url 编码。 */
export function newSecret(): string {
  return randomBytes(32).toString('base64url');
}

export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}
