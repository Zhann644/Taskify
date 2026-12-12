import { randomUUID } from 'node:crypto';
import { EVENT_RING_SIZE } from '../shared/paths';
import type { EventFilter, EventPayloads, ServerEvent, TaskEventOf, TaskEventType } from '../shared/types';

export function matchesFilter(event: ServerEvent, filter?: EventFilter): boolean {
  if (!filter) return true;
  if (filter.taskId && event.taskId !== filter.taskId) return false;
  if (filter.types && !filter.types.has(event.type)) return false;
  return true;
}

/**
 * 服务端事件总线：发布、订阅、按 seq 回放。
 * 事件只存在内存；离线客户端用 /v1/tasks?updatedSince= 对齐。
 */
export class EventBus {
  readonly instanceId = randomUUID();
  private seq = 0;
  private readonly ring: ServerEvent[] = [];
  private readonly listeners = new Set<(event: ServerEvent) => void>();

  constructor(private readonly capacity: number = EVENT_RING_SIZE) {
    if (capacity <= 0) throw new Error('event bus capacity must be positive');
  }

  get currentSeq(): number {
    return this.seq;
  }

  get bufferedCount(): number {
    return this.ring.length;
  }

  publish<K extends TaskEventType>(type: K, data: EventPayloads[K], taskId?: string): TaskEventOf<K> {
    this.seq += 1;
    const event = {
      seq: this.seq,
      type,
      at: new Date().toISOString(),
      ...(taskId ? { taskId } : {}),
      data,
    } as TaskEventOf<K>;

    this.ring.push(event as ServerEvent);
    if (this.ring.length > this.capacity) this.ring.shift();

    for (const listener of this.listeners) {
      try {
        listener(event as ServerEvent);
      } catch {
        // 订阅者异常不能影响发布者（任务生命周期）。
      }
    }
    return event;
  }

  subscribe(listener: (event: ServerEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** 回放 seq 之后的事件；新连接（seq=0）回放缓冲内的最近事件。 */
  replayAfter(seq: number, filter?: EventFilter): { reset: boolean; events: ServerEvent[] } {
    if (seq <= 0) {
      return { reset: false, events: this.ring.filter((event) => matchesFilter(event, filter)) };
    }
    if (seq > this.seq) return { reset: true, events: [] };

    const oldest = this.ring[0]?.seq;
    if (oldest !== undefined && seq < oldest - 1) {
      return { reset: true, events: [] };
    }

    return {
      reset: false,
      events: this.ring.filter((event) => event.seq > seq && matchesFilter(event, filter)),
    };
  }
}
