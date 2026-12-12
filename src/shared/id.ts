import { createHash, randomBytes } from 'node:crypto';

const TASK_ID_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

/** 生成 t_xxxxxx 形式的短任务 ID。 */
export function newTaskId(): string {
  const bytes = randomBytes(6);
  let suffix = '';
  for (let i = 0; i < 6; i += 1) {
    suffix += TASK_ID_ALPHABET[(bytes[i] ?? 0) % TASK_ID_ALPHABET.length];
  }
  return `t_${suffix}`;
}

/** 32 字节随机 secret，base64url 编码。 */
export function newSecret(): string {
  return randomBytes(32).toString('base64url');
}

export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}
